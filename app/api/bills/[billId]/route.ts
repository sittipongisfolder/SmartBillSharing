import { NextRequest, NextResponse } from "next/server";
import { requireUser, isSessionUser, type SessionUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import Bill from "@/models/bill";
import SlipReference from "@/models/slipReference";
import { notifyBillUpdated, notifyBillAddedYou, notifyBillClosed } from "@/lib/notify";
import { idOf, redactForViewer } from "@/lib/billAccess";
import { changeShare, computeBillStatus, isOwnerRow, isParticipantPaid, paidAmountOf, paidAndDue, type BillStatus } from "@/lib/billStatus";
import { CHARGES_FIXED_TEXT, type StoredParts } from "@/lib/billCharges";
import { hasCharges } from "@/lib/chargeView";
import { fixedMoney, type FixedMoney } from "@/lib/fixedMoney";
import { BILL_CHANGED_TEXT, saveIfUnchanged } from "@/lib/billSave";
import {
  MAX_ITEMS,
  MAX_PARTICIPANTS,
  checkShares,
  addableUserIds,
  keepDeletedName,
  reopensForDeleted,
  DELETED_OWES_TEXT,
  NOT_ADDABLE_TEXT,
  isSplitType,
  type SplitType,
} from "@/lib/billParticipants";
import { addSatang, editedEqualShares, fromSatang, moneyInSatang, parseMoney, toSatang } from "@/lib/money";
import { isObjectIdString } from "@/lib/validation";
import { recordAudit } from "@/lib/audit";
import { isTripLocked, keepOnTrip, NOT_ON_TRIP_TEXT, peopleOfOpenTrip, tripFor, TRIP_LOCKED_TEXT } from "@/lib/trip/store";
import { DELETED_USER_NAME } from "@/lib/deletedUser";

type SlipInfo = {
  imageUrl?: string;
  publicId?: string;
  provider?: string;
  reference?: string;
  checkedAt?: Date;
  verified?: boolean;
};

type ParticipantDoc = {
  _id?: unknown;
  userId?: unknown;
  guestId?: unknown;
  kind?: "user" | "guest_placeholder" | "guest";
  name: string;
  amount: number;
  parts?: StoredParts;
  paidAmount?: number;
  paymentStatus?: string;
  slipInfo?: SlipInfo;
  paidAt?: Date;
  joinedAt?: Date;
};

type BillItemDoc = {
  items: string;
  price: number;
  qty?: number;
  unitPrice?: number;
  splitMode?: "equal" | "single" | "shared";
  assignedParticipantIds?: unknown[];
};

type UpdateBillBody = {
  title?: unknown;
  description?: unknown;
  items?: Array<{ items?: unknown; price?: unknown }>;
  totalPrice?: unknown;
  splitType?: unknown;
  participants?: Array<{ userId?: unknown; name?: unknown; amount?: unknown }>;
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function normalizeSlipInfo(slipInfo?: SlipInfo) {
  if (!slipInfo) return undefined;

  return {
    imageUrl: slipInfo.imageUrl ?? "",
    publicId: slipInfo.publicId ?? "",
    provider: slipInfo.provider ?? "",
    reference: slipInfo.reference ?? "",
    checkedAt: slipInfo.checkedAt ? new Date(slipInfo.checkedAt).toISOString() : "",
    verified: Boolean(slipInfo.verified),
  };
}

/** A Mongoose document or subdocument as a plain object with its fields. */
function toPlain<T>(doc: T): T {
  const maybe = doc as unknown as { toObject?: () => T };
  return typeof maybe?.toObject === "function" ? maybe.toObject() : doc;
}

const itemsSignature = (items: Array<{ items?: unknown; price?: unknown }>) =>
  items.map((it) => `${String(it.items ?? "").trim()}:${toSatang(Number(it.price) || 0)}`).join("|");

/** True when the sent list asks for other people, names or Shares than the bill holds. */
function peopleDiffer(sent: unknown, stored: ParticipantDoc[]): boolean {
  // No list, or an empty one, leaves the people as they are.
  if (!Array.isArray(sent) || sent.length === 0) return false;
  if (sent.length !== stored.length) return true;
  const keyOf = (p: { userId?: unknown; guestId?: unknown; _id?: unknown }) => idOf(p.userId) || idOf(p.guestId) || idOf(p._id);
  const left = new Map(stored.map((p) => [keyOf(p), p]));
  return sent.some((row: ParticipantDoc | null) => {
    const old = left.get(keyOf(row ?? {}));
    // Each stored person answers for one sent row.
    if (!row || !old || !left.delete(keyOf(row))) return true;
    const renamed = typeof row.name === "string" && row.name.trim() !== "" && row.name.trim() !== old.name;
    const moved = row.amount !== undefined && moneyInSatang(parseMoney(row.amount)) !== toSatang(Number(old.amount) || 0);
    return renamed || moved;
  });
}

/** The refusal of a money change on a bill whose money is fixed. */
const FIXED_TEXT: Record<FixedMoney, string> = {
  guests: "บิลนี้มีผู้ร่วมบิลแบบ Guest จึงแก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่",
  charges: CHARGES_FIXED_TEXT,
  by_item: "บิลแบบตามรายการแก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่",
};

type RouteContext = { params: Promise<{ billId: string }> };

export async function GET(_req: NextRequest, ctx: RouteContext) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const sessionUserId = sessionUser.id;

    const { billId } = await ctx.params;
    if (!isObjectIdString(billId)) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    await connectMongoDB();

    const bill = await Bill.findById(billId)
      .populate("createdBy", "name email bank bankAccountNumber promptPayPhone")
      .populate("participants.userId", "name email")
      .lean();

    if (!bill) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    const rawCreatedBy = (bill as unknown as { createdBy?: unknown }).createdBy;
    const ownerId = idOf(rawCreatedBy);
    const isOwner = ownerId === String(sessionUserId);

    const rawParticipants = (bill as unknown as { participants?: ParticipantDoc[] }).participants ?? [];
    const isParticipant = rawParticipants.some((p) => idOf(p.userId) === String(sessionUserId));

    // Everyone on a trip sees every bill of it, but whom to pay is for the people of the bill.
    const onBill = isOwner || isParticipant;
    if (!onBill && !(bill.tripId && (await tripFor(String(bill.tripId), sessionUserId)))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const normalizedBill = {
      ...(bill as Record<string, unknown>),
      _id: String((bill as { _id: unknown })._id),

      createdBy: isObject(rawCreatedBy)
        ? {
            _id: ownerId,
            name: (rawCreatedBy as { name?: string }).name ?? "",
            ...(onBill
              ? {
                  email: (rawCreatedBy as { email?: string }).email ?? "",
                  bank: (rawCreatedBy as { bank?: string }).bank ?? "",
                  bankAccountNumber: (rawCreatedBy as { bankAccountNumber?: string }).bankAccountNumber ?? "",
                  promptPayPhone: (rawCreatedBy as { promptPayPhone?: string }).promptPayPhone ?? "",
                }
              : {}),
          }
        : rawCreatedBy,

      participants: rawParticipants.map((p) => ({
        _id: String(p._id ?? ""),
        kind: p.kind ?? (p.guestId ? "guest" : "user"),
        userId: idOf(p.userId),
        guestId: idOf(p.guestId),
        name: p.name ?? "",
        amount: Number(p.amount ?? 0),
        parts: p.parts,
        paymentStatus: isParticipantPaid(p.paymentStatus) ? "paid" : "unpaid",
        ...paidAndDue(p, isOwnerRow(p, ownerId)),
        slipInfo: normalizeSlipInfo(p.slipInfo),
        paidAt: p.paidAt ? new Date(p.paidAt).toISOString() : null,
        joinedAt: p.joinedAt ? new Date(p.joinedAt).toISOString() : null,
      })),
    };

    return NextResponse.json({ bill: redactForViewer(normalizedBill, String(sessionUserId)) }, { status: 200 });
  } catch (error) {
    console.error("❌ Error GET bill:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

/** How often an edit starts over when a payment lands while it is being worked out. */
const EDIT_ATTEMPTS = 3;

// Editing a published bill. Two rules keep the money right:
//  - a person who has paid stays on the bill, and what they paid stays counted:
//    a changed share leaves them owing, or owed, the difference;
//  - on a bill split by item, one with guests, or one with Charge lines, the
//    shares come from the create page, so only the title and the note can
//    change here. Changing the items or the total there would leave shares that
//    no longer add up to it.
export async function PATCH(req: NextRequest, ctx: RouteContext) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;

    const { billId } = await ctx.params;
    if (!isObjectIdString(billId)) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    const body = (await req.json().catch(() => null)) as UpdateBillBody | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    const first: FirstRead = {};
    for (let attempt = 0; attempt < EDIT_ATTEMPTS; attempt += 1) {
      const res = await editBill(billId, body, sessionUser, first);
      if (res) return res;
    }
    return NextResponse.json({ error: BILL_CHANGED_TEXT }, { status: 409 });
  } catch (error) {
    console.error("❌ Error updating bill:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

/** The bill as the edit first read it, as editSignature puts it. */
type FirstRead = { signature?: string };

/** Everything an edit can change and a payment leaves alone. */
function editSignature(bill: {
  title?: unknown;
  description?: unknown;
  items?: unknown;
  splitType?: unknown;
  totalPrice?: unknown;
  participants?: unknown;
}): string {
  const people = ((bill.participants as ParticipantDoc[] | undefined) ?? [])
    .map((p) => JSON.stringify([idOf(p.userId) || idOf(p.guestId) || idOf(p._id), p.name ?? "", toSatang(Number(p.amount) || 0)]))
    .sort();
  return JSON.stringify([
    String(bill.title ?? ""),
    String(bill.description ?? ""),
    itemsSignature((bill.items as BillItemDoc[] | undefined) ?? []),
    bill.splitType,
    toSatang(Number(bill.totalPrice) || 0),
    people,
  ]);
}

/**
 * One reading, change and save of the bill. Null when the bill was written by
 * someone else in between: nothing was saved, and the edit has to be worked out
 * again on what is stored now (a person may have paid). It is saved then only if
 * payments are all that changed: the body was written for the bill as first read,
 * and saving it over another edit would undo that edit. A bill that already holds
 * what the body asks for (the same save sent twice) is answered as saved.
 */
async function editBill(billId: string, body: UpdateBillBody, sessionUser: SessionUser, first: FirstRead): Promise<NextResponse | null> {
  const sessionUserId = sessionUser.id;
  const billDoc = await Bill.findById(billId);
  if (!billDoc) {
    return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  }

  const ownerId = idOf(billDoc.createdBy);
  if (String(sessionUserId) !== ownerId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (await isTripLocked(billDoc)) return NextResponse.json({ error: TRIP_LOCKED_TEXT }, { status: 409 });

  const stored = editSignature(billDoc);
  first.signature ??= stored;
  const editedMeanwhile = stored !== first.signature;

  const prevTitle = String(billDoc.title ?? "");
  const prevDesc = String(billDoc.description ?? "");
  const prevTotal = Number(billDoc.totalPrice ?? 0) || 0;
  const prevSplit = billDoc.splitType as SplitType;
  const prevBillStatus = (billDoc.billStatus as BillStatus) ?? "unpaid";
  const prevItems = ((billDoc.items as unknown as BillItemDoc[]) ?? []).map((it) => toPlain(it));
  const prevItemsSig = itemsSignature(prevItems);

  const nextTitle = (typeof body.title === "string" ? body.title : prevTitle).trim().slice(0, 120);
  if (!nextTitle) {
    return NextResponse.json({ error: "กรุณากรอกชื่อบิล" }, { status: 400 });
  }
  const nextDescription = (typeof body.description === "string" ? body.description : prevDesc)
    .trim()
    .slice(0, 500);

  // Plain copies: spreading a Mongoose subdocument copies its internals, not
  // its fields, so `{ ...p }` had no userId or paymentStatus.
  const oldParticipants = ((billDoc.participants as unknown as ParticipantDoc[]) ?? []).map((p) => toPlain(p));

  const withCharges = hasCharges(billDoc);
  const fixed = fixedMoney({
    splitType: prevSplit,
    participants: oldParticipants,
    chargeLines: billDoc.chargeLines,
    wholeBaht: billDoc.wholeBaht,
  });

  // ----- items and total -----
  const bodyItems = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : null;
  const nextItems = bodyItems
    ? bodyItems
        .map((it, index) => {
          const name = typeof it?.items === "string" ? it.items.trim().slice(0, 120) : "";
          const price = parseMoney(it?.price);
          if (!name || !(price > 0)) return null;
          // The same row keeps its quantity when its price did not change.
          const old = prevItems[index];
          const samePrice = old && toSatang(old.price) === toSatang(price);
          return samePrice ? { ...old, items: name, price } : { items: name, price };
        })
        .filter((it): it is NonNullable<typeof it> => it !== null)
    : prevItems;

  // On a bill with charges, taking every item off is a money change like any other: refused below.
  if (nextItems.length === 0 && !(withCharges && bodyItems)) {
    return NextResponse.json({ error: "กรุณาเพิ่มรายการอย่างน้อย 1 รายการ" }, { status: 400 });
  }

  const givenTotal = parseMoney(body.totalPrice);
  const itemsChanged = itemsSignature(nextItems) !== prevItemsSig;
  // A typed total wins. Without one the bill keeps its total (it may hold a
  // service charge the items do not show) unless the items themselves changed.
  const nextTotal =
    givenTotal > 0
      ? givenTotal
      : itemsChanged
        ? round2(nextItems.reduce((sum, it) => sum + it.price, 0))
        : prevTotal;
  // Elsewhere a total of 0, or one that is not money, counts as not sent.
  const refusedTotal = withCharges && body.totalPrice !== undefined && body.totalPrice !== null && !(givenTotal > 0);
  const totalChanged = refusedTotal || toSatang(nextTotal) !== toSatang(prevTotal);

  const requestedSplit = isSplitType(body.splitType) ? body.splitType : prevSplit;

  if (fixed) {
    // Such a bill's edit writes no share, so it never starts over because of one.
    if (editedMeanwhile) return NextResponse.json({ error: BILL_CHANGED_TEXT }, { status: 409 });

    const peopleChanged = withCharges && peopleDiffer(body.participants, oldParticipants);
    if (itemsChanged || totalChanged || requestedSplit !== prevSplit || peopleChanged) {
      return NextResponse.json({ error: FIXED_TEXT[fixed] }, { status: 409 });
    }

    billDoc.title = nextTitle;
    billDoc.description = nextDescription;
    if (!(await saveIfUnchanged(billDoc))) return null;
    await recordAudit({
      actor: { kind: "user", id: String(sessionUserId), email: sessionUser.email ?? null },
      action: "BILL_UPDATED",
      targetType: "bill",
      targetId: billId,
      meta: { title: nextTitle, fields: [prevTitle !== nextTitle ? "title" : "", prevDesc !== nextDescription ? "description" : ""].filter(Boolean) },
    });

    const changed = prevTitle !== nextTitle || prevDesc !== nextDescription;
    if (changed) {
      const hint = [prevTitle !== nextTitle ? "ชื่อบิล" : "", prevDesc !== nextDescription ? "หมายเหตุ" : ""]
        .filter(Boolean)
        .join(", ");
      try {
        await notifyBillUpdated({ billId, actorUserId: sessionUserId, hint });
      } catch (err) {
        console.error("⚠️ notifyBillUpdated failed:", err);
      }
    }

    const updated = await Bill.findById(billId)
      .populate("createdBy", "name email bank bankAccountNumber promptPayPhone")
      .populate("participants.userId", "name email")
      .lean();
    return NextResponse.json({ bill: updated }, { status: 200 });
  }

  if (requestedSplit === "personal") {
    return NextResponse.json(
      { error: "เปลี่ยนเป็นแบบตามรายการจากหน้านี้ไม่ได้ กรุณาสร้างบิลใหม่" },
      { status: 400 },
    );
  }

  // ----- participants -----
  const oldByUserId = new Map<string, ParticipantDoc>();
  for (const p of oldParticipants) {
    const uid = idOf(p.userId);
    if (uid) oldByUserId.set(uid, p);
  }

  const seen = new Set<string>();
  const requested = (Array.isArray(body.participants) ? body.participants : [])
    .map((p) => ({
      userId: typeof p?.userId === "string" ? p.userId.trim() : idOf(p?.userId),
      name: typeof p?.name === "string" ? p.name.trim().slice(0, 80) : "",
      amount: parseMoney(p?.amount),
    }))
    .filter((p) => {
      if (!isObjectIdString(p.userId) || seen.has(p.userId)) return false;
      seen.add(p.userId);
      return true;
    });

  // Without a participant list the people stay as they are.
  const rows = requested.length > 0
    ? requested
    : oldParticipants.map((p) => ({ userId: idOf(p.userId), name: p.name, amount: Number(p.amount) || 0 }));

  if (!rows.some((p) => isOwnerRow(p, ownerId))) {
    const oldOwner = oldByUserId.get(ownerId);
    rows.unshift({
      userId: ownerId,
      name: oldOwner?.name ?? sessionUser.name ?? "เจ้าของบิล",
      amount: 0,
    });
  }

  if (rows.length > MAX_PARTICIPANTS) {
    return NextResponse.json({ error: "ผู้ร่วมบิลมากเกินไป" }, { status: 400 });
  }

  const addedIds = rows.map((p) => p.userId).filter((id) => !oldByUserId.has(id));
  if (addedIds.length > 0) {
    const trip = billDoc.tripId ? await peopleOfOpenTrip(String(billDoc.tripId), ownerId) : null;
    if (trip && !trip.ok) return NextResponse.json({ error: trip.error }, { status: trip.status });
    const known = trip ? trip.people : await addableUserIds(ownerId, addedIds);
    if (addedIds.some((id) => !known.has(id))) {
      return NextResponse.json({ error: trip ? NOT_ON_TRIP_TEXT : NOT_ADDABLE_TEXT }, { status: 400 });
    }
  }

  if (requestedSplit === "equal") {
    const stored = { total: prevTotal, people: oldParticipants.map((p) => ({ userId: idOf(p.userId), amount: Number(p.amount) || 0 })) };
    const shares = editedEqualShares(nextTotal, rows.map((p) => p.userId), prevSplit === "equal" ? stored : null);
    rows.forEach((p, index) => {
      p.amount = shares[index] ?? 0;
    });
  }

  const check = checkShares(
    rows.map((p) => p.amount),
    nextTotal,
  );
  if (!check.ok) return NextResponse.json({ error: check.message }, { status: 400 });

  // A person with money counted keeps their place on the bill, or the money
  // would vanish with them. That includes one who is short after a raise.
  const nextIds = new Set(rows.map((p) => p.userId));
  const paidOthers = oldParticipants.filter((p) => !isOwnerRow(p, ownerId) && paidAmountOf(p) > 0);
  for (const paid of paidOthers) {
    if (!nextIds.has(idOf(paid.userId))) {
      return NextResponse.json(
        {
          error: `${paid.name} จ่ายแล้ว จึงเปลี่ยนยอดหรือนำออกจากบิลไม่ได้ หากต้องแก้ ให้เปลี่ยนสถานะของ ${paid.name} กลับเป็นยังไม่จ่ายก่อน`,
        },
        { status: 409 },
      );
    }
  }

  const keepsName = await keepDeletedName(oldParticipants);
  const nextParticipants: ParticipantDoc[] = rows.map((p) => {
    const old = oldByUserId.get(p.userId);
    const next: ParticipantDoc = {
      ...(old?._id ? { _id: old._id } : {}),
      kind: "user",
      userId: p.userId,
      name: keepsName.has(p.userId) ? DELETED_USER_NAME : p.name || old?.name || "",
      amount: old?.amount ?? 0,
      paidAmount: old?.paidAmount,
      paymentStatus: old?.paymentStatus ?? "unpaid",
      slipInfo: old?.slipInfo,
      paidAt: old?.paidAt,
      joinedAt: old?.joinedAt,
    };
    changeShare(next, p.amount, isOwnerRow(p, ownerId));
    return next;
  });

  if (nextParticipants.some((p) => !p.name)) {
    return NextResponse.json({ error: "ผู้ร่วมบิลต้องมีชื่อ" }, { status: 400 });
  }

  const participantsChanged =
    nextParticipants.length !== oldParticipants.length ||
    nextParticipants.some((p) => {
      const old = oldByUserId.get(idOf(p.userId));
      return !old || toSatang(Number(old.amount) || 0) !== toSatang(p.amount);
    });

  if (editedMeanwhile) {
    const asked = editSignature({
      title: nextTitle,
      description: nextDescription,
      items: nextItems,
      splitType: requestedSplit,
      totalPrice: nextTotal,
      participants: nextParticipants,
    });
    if (asked !== stored) return NextResponse.json({ error: BILL_CHANGED_TEXT }, { status: 409 });
    return NextResponse.json({ bill: await populatedBill(billId) }, { status: 200 });
  }

  const dues = nextParticipants.flatMap((p) => {
    const old = oldByUserId.get(idOf(p.userId));
    const owners = isOwnerRow(p, ownerId);
    return old ? [{ userId: p.userId, dueBefore: paidAndDue(old, owners).due, due: paidAndDue(p, owners).due }] : [];
  });
  if (await reopensForDeleted(dues, ownerId)) {
    return NextResponse.json({ error: DELETED_OWES_TEXT }, { status: 409 });
  }

  billDoc.title = nextTitle;
  billDoc.description = nextDescription;
  billDoc.items = nextItems as unknown as typeof billDoc.items;
  billDoc.totalPrice = nextTotal;
  billDoc.splitType = requestedSplit;
  billDoc.participants = nextParticipants as unknown as typeof billDoc.participants;
  billDoc.billStatus = computeBillStatus(nextParticipants, ownerId);

  if (!(await saveIfUnchanged(billDoc))) return null;
  if (billDoc.tripId && addedIds.length > 0) await keepOnTrip(billDoc.tripId, addedIds);

  // What the people other than the owner have paid and still owe, together.
  const others = nextParticipants.filter((p) => !isOwnerRow(p, ownerId)).map((p) => paidAndDue(p, false));
  await recordAudit({
    actor: { kind: "user", id: String(sessionUserId), email: sessionUser.email ?? null },
    action: "BILL_UPDATED",
    targetType: "bill",
    targetId: billId,
    meta: {
      title: nextTitle,
      total: nextTotal,
      previousTotal: prevTotal,
      splitType: requestedSplit,
      people: nextParticipants.length,
      paidAmount: fromSatang(addSatang(...others.map((p) => toSatang(p.paidAmount)))),
      due: fromSatang(addSatang(...others.map((p) => toSatang(p.due)))),
    },
  });

  const hintParts: string[] = [];
  if (prevTitle !== nextTitle) hintParts.push("ชื่อบิล");
  if (itemsChanged) hintParts.push("รายการ/ราคา");
  if (totalChanged) hintParts.push("ยอดรวม");
  if (prevSplit !== requestedSplit) hintParts.push("วิธีหาร");
  if (participantsChanged) hintParts.push("ผู้ร่วมบิล/ยอดของแต่ละคน");
  if (prevDesc !== nextDescription) hintParts.push("หมายเหตุ");

  if (hintParts.length > 0) {
    try {
      await notifyBillUpdated({ billId, actorUserId: sessionUserId, hint: hintParts.join(", ") });
    } catch (err) {
      console.error("⚠️ notifyBillUpdated failed:", err);
    }
  }

  if (addedIds.length > 0) {
    try {
      await notifyBillAddedYou({ billId, actorUserId: sessionUserId });
    } catch (err) {
      console.error("⚠️ notifyBillAddedYou (on edit) failed:", err);
    }
  }

  if (prevBillStatus !== "paid" && billDoc.billStatus === "paid") {
    try {
      await notifyBillClosed({ billId });
    } catch (err) {
      console.error("⚠️ notifyBillClosed failed:", err);
    }
  }

  return NextResponse.json({ bill: await populatedBill(billId) }, { status: 200 });
}

/** The bill as the edit sheet gets it back. */
function populatedBill(billId: string) {
  return Bill.findById(billId)
    .populate("createdBy", "name email bank bankAccountNumber promptPayPhone")
    .populate("participants.userId", "name email")
    .lean();
}

export async function DELETE(_req: NextRequest, ctx: RouteContext) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const sessionUserId = sessionUser.id;

    const { billId } = await ctx.params;
    if (!isObjectIdString(billId)) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    await connectMongoDB();

    const billDoc = await Bill.findById(billId);
    if (!billDoc) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    if (String(sessionUserId) !== idOf(billDoc.createdBy)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const locked = NextResponse.json({ error: TRIP_LOCKED_TEXT }, { status: 409 });
    if (await isTripLocked(billDoc)) return locked;
    if ((await Bill.deleteOne({ _id: billId, tripLock: null })).deletedCount === 0) return locked;
    await recordAudit({
      actor: { kind: "user", id: String(sessionUserId), email: sessionUser.email ?? null },
      action: "BILL_DELETED",
      targetType: "bill",
      targetId: billId,
      meta: { title: billDoc.title, total: billDoc.totalPrice, stage: billDoc.stage },
    });
    // The transfers that paid this bill are free again, so the same slips can
    // pay a bill made to replace it.
    await SlipReference.deleteMany({ billId });

    return NextResponse.json({ message: "Bill deleted successfully" }, { status: 200 });
  } catch (error) {
    console.error("❌ Error deleting bill:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
