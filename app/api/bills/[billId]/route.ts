import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/authOptions";
import { connectMongoDB } from "@/lib/mongodb";
import Bill from "@/models/bill";
import SlipReference from "@/models/slipReference";
import { notifyBillUpdated, notifyBillAddedYou, notifyBillClosed } from "@/lib/notify";
import { idOf } from "@/lib/billAccess";
import { computeBillStatus, isParticipantPaid, type BillStatus } from "@/lib/billStatus";
import {
  MAX_ITEMS,
  MAX_PARTICIPANTS,
  checkShares,
  addableUserIds,
  NOT_ADDABLE_TEXT,
  isSplitType,
  type SplitType,
} from "@/lib/billParticipants";
import { parseMoney, splitEqually, toSatang } from "@/lib/money";
import { isObjectIdString } from "@/lib/validation";
import { recordAudit } from "@/lib/audit";

type PaymentStatus = "unpaid" | "paid";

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

type RouteContext = { params: Promise<{ billId: string }> };

export async function GET(_req: NextRequest, ctx: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUserId = (session?.user as { id?: string } | undefined)?.id;

    if (!sessionUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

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

    if (!isOwner && !isParticipant) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const normalizedBill = {
      ...(bill as Record<string, unknown>),
      _id: String((bill as { _id: unknown })._id),

      createdBy: isObject(rawCreatedBy)
        ? {
            _id: ownerId,
            name: (rawCreatedBy as { name?: string }).name ?? "",
            email: (rawCreatedBy as { email?: string }).email ?? "",
            bank: (rawCreatedBy as { bank?: string }).bank ?? "",
            bankAccountNumber: (rawCreatedBy as { bankAccountNumber?: string }).bankAccountNumber ?? "",
            promptPayPhone: (rawCreatedBy as { promptPayPhone?: string }).promptPayPhone ?? "",
          }
        : rawCreatedBy,

      participants: rawParticipants.map((p) => ({
        _id: String(p._id ?? ""),
        kind: p.kind ?? (p.guestId ? "guest" : "user"),
        userId: idOf(p.userId),
        guestId: idOf(p.guestId),
        name: p.name ?? "",
        amount: Number(p.amount ?? 0),
        paymentStatus: isParticipantPaid(p.paymentStatus) ? "paid" : "unpaid",
        slipInfo: normalizeSlipInfo(p.slipInfo),
        paidAt: p.paidAt ? new Date(p.paidAt).toISOString() : null,
        joinedAt: p.joinedAt ? new Date(p.joinedAt).toISOString() : null,
      })),
    };

    if (isOwner) {
      return NextResponse.json({ bill: normalizedBill }, { status: 200 });
    }

    const safeBill = {
      ...normalizedBill,
      participants: normalizedBill.participants.map((p) =>
        p.userId === String(sessionUserId) ? p : { ...p, slipInfo: undefined },
      ),
    };

    return NextResponse.json({ bill: safeBill }, { status: 200 });
  } catch (error) {
    console.error("❌ Error GET bill:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

// Editing a published bill. Two rules keep the money right:
//  - a person who has paid keeps their amount, and stays on the bill;
//  - on a bill split by item, or one with guests, the shares come from the
//    create page, so only the title and the note can change here. Changing the
//    items or the total there would leave shares that no longer add up to it.
export async function PATCH(req: NextRequest, ctx: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUserId = (session?.user as { id?: string } | undefined)?.id;

    if (!sessionUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { billId } = await ctx.params;
    if (!isObjectIdString(billId)) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    const body = (await req.json().catch(() => null)) as UpdateBillBody | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    const billDoc = await Bill.findById(billId);
    if (!billDoc) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    const ownerId = idOf(billDoc.createdBy);
    if (String(sessionUserId) !== ownerId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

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

    const hasGuests = oldParticipants.some(
      (p) => idOf(p.guestId) !== "" || p.kind === "guest" || p.kind === "guest_placeholder",
    );
    const sharesFixed = hasGuests || prevSplit === "personal";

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

    if (nextItems.length === 0) {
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
    const totalChanged = toSatang(nextTotal) !== toSatang(prevTotal);

    const requestedSplit = isSplitType(body.splitType) ? body.splitType : prevSplit;

    if (sharesFixed) {
      if (itemsChanged || totalChanged || requestedSplit !== prevSplit) {
        return NextResponse.json(
          {
            error: hasGuests
              ? "บิลนี้มีผู้ร่วมบิลแบบ Guest จึงแก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่"
              : "บิลที่แบ่งตามรายการแก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่",
          },
          { status: 409 },
        );
      }

      billDoc.title = nextTitle;
      billDoc.description = nextDescription;
      await billDoc.save();
      await recordAudit({
        actor: { kind: "user", id: String(sessionUserId), email: session?.user?.email ?? null },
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
        { error: "เปลี่ยนเป็นแบ่งตามรายการจากหน้านี้ไม่ได้ กรุณาสร้างบิลใหม่" },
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

    if (!rows.some((p) => p.userId === ownerId)) {
      const oldOwner = oldByUserId.get(ownerId);
      rows.unshift({
        userId: ownerId,
        name: oldOwner?.name ?? (session?.user as { name?: string } | undefined)?.name ?? "เจ้าของบิล",
        amount: 0,
      });
    }

    if (rows.length > MAX_PARTICIPANTS) {
      return NextResponse.json({ error: "ผู้ร่วมบิลมากเกินไป" }, { status: 400 });
    }

    const addedIds = rows.map((p) => p.userId).filter((id) => !oldByUserId.has(id));
    if (addedIds.length > 0) {
      const known = await addableUserIds(ownerId, addedIds);
      if (addedIds.some((id) => !known.has(id))) {
        return NextResponse.json({ error: NOT_ADDABLE_TEXT }, { status: 400 });
      }
    }

    if (requestedSplit === "equal") {
      const shares = splitEqually(nextTotal, rows.length);
      rows.forEach((p, index) => {
        p.amount = shares[index] ?? 0;
      });
    }

    const check = checkShares(
      rows.map((p) => p.amount),
      nextTotal,
    );
    if (!check.ok) return NextResponse.json({ error: check.message }, { status: 400 });

    // A person who has paid keeps their amount and their place on the bill.
    const nextIds = new Set(rows.map((p) => p.userId));
    // (A row marked paid only because its share was 0 has paid nothing.)
    const hasPaidMoney = (p: ParticipantDoc | undefined) =>
      !!p && isParticipantPaid(p.paymentStatus) && toSatang(Number(p.amount) || 0) > 0;
    const paidOthers = oldParticipants.filter((p) => idOf(p.userId) !== ownerId && hasPaidMoney(p));
    for (const paid of paidOthers) {
      const uid = idOf(paid.userId);
      const next = rows.find((p) => p.userId === uid);
      if (!nextIds.has(uid) || !next || toSatang(next.amount) !== toSatang(Number(paid.amount) || 0)) {
        return NextResponse.json(
          {
            error: `${paid.name} จ่ายแล้ว จึงเปลี่ยนยอดหรือนำออกจากบิลไม่ได้ หากต้องแก้ ให้เปลี่ยนสถานะของ ${paid.name} กลับเป็นยังไม่จ่ายก่อน`,
          },
          { status: 409 },
        );
      }
    }

    const nextParticipants: ParticipantDoc[] = rows.map((p) => {
      const old = oldByUserId.get(p.userId);
      const isOwnerRow = p.userId === ownerId;
      // The owner paid the shop, and a share of 0 owes nothing.
      const paid = isOwnerRow || toSatang(p.amount) === 0 || hasPaidMoney(old);
      const status: PaymentStatus = paid ? "paid" : "unpaid";
      return {
        ...(old?._id ? { _id: old._id } : {}),
        kind: "user",
        userId: p.userId,
        name: p.name || old?.name || "",
        amount: p.amount,
        paymentStatus: status,
        slipInfo: old?.slipInfo,
        paidAt: paid ? (old?.paidAt ?? new Date()) : undefined,
        joinedAt: old?.joinedAt,
      };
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

    billDoc.title = nextTitle;
    billDoc.description = nextDescription;
    billDoc.items = nextItems as unknown as typeof billDoc.items;
    billDoc.totalPrice = nextTotal;
    billDoc.splitType = requestedSplit;
    billDoc.participants = nextParticipants as unknown as typeof billDoc.participants;
    billDoc.billStatus = computeBillStatus(nextParticipants, ownerId);

    await billDoc.save();
    await recordAudit({
      actor: { kind: "user", id: String(sessionUserId), email: session?.user?.email ?? null },
      action: "BILL_UPDATED",
      targetType: "bill",
      targetId: billId,
      meta: { title: nextTitle, total: nextTotal, previousTotal: prevTotal, splitType: requestedSplit, people: nextParticipants.length },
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

    const updated = await Bill.findById(billId)
      .populate("createdBy", "name email bank bankAccountNumber promptPayPhone")
      .populate("participants.userId", "name email")
      .lean();

    return NextResponse.json({ bill: updated }, { status: 200 });
  } catch (error) {
    console.error("❌ Error updating bill:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, ctx: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUserId = (session?.user as { id?: string } | undefined)?.id;

    if (!sessionUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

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

    await Bill.deleteOne({ _id: billId });
    await recordAudit({
      actor: { kind: "user", id: String(sessionUserId), email: session?.user?.email ?? null },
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
