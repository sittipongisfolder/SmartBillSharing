import { NextResponse } from "next/server";
import mongoose from "mongoose";

import { connectMongoDB } from "@/lib/mongodb";
import Bill from "@/models/bill";
import User from "@/models/user";
import { recordAudit } from "@/lib/audit";
import { withoutParts } from "@/lib/billAccess";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import SlipReference from "@/models/slipReference";
import { adminTripOf, isTripLocked, TRIP_BILL_TEXT, TRIP_LOCKED_TEXT } from "@/lib/trip/store";
import { isObjectIdString } from "@/lib/validation";
import { CHARGES_FIXED_ADMIN_TEXT } from "@/lib/billCharges";
import { hasCharges } from "@/lib/chargeView";
import { BILL_CHANGED_TEXT, saveIfUnchanged } from "@/lib/billSave";
import { changeShare, computeBillStatus, isOwnerRow, isParticipantPaid, markPaidByHand, markUnpaidByHand, paidAndDue, reconcilePaid } from "@/lib/billStatus";
import { addSatang, fromSatang, sharesMatchTotal, subtractSatang, toSatang } from "@/lib/money";
import { DELETED_OWES_TEXT, keepDeletedName, reopensForDeleted } from "@/lib/billParticipants";

type PricedItem = { price?: number };
const itemsSatang = (items: PricedItem[]) => addSatang(...items.map((item) => toSatang(Number(item.price) || 0)));

type SplitType = "equal" | "percentage" | "personal";
type BillStatus = "unpaid" | "pending" | "paid";

type BillUpdateBody = Partial<{
  title: string;
  description: string;
  splitType: SplitType;
  billStatus: BillStatus;
  total: number;
  totalPrice: number;
  items: Array<Record<string, unknown>>;
  participants: Array<Record<string, unknown>>;
}>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function toNum(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function normalizeItem(raw: unknown) {
  const row = isRecord(raw) ? raw : {};

  const itemName =
    typeof row.items === "string"
      ? row.items.trim()
      : typeof row.name === "string"
        ? row.name.trim()
        : "";

  const qty = Math.max(1, toNum(row.qty, 1));

  const unitPrice =
    typeof row.unitPrice === "number"
      ? Math.max(0, row.unitPrice)
      : typeof row.unit_price === "number"
        ? Math.max(0, row.unit_price)
        : typeof row.price === "number" && qty > 0
          ? Math.max(0, row.price / qty)
          : toNum(row.unitPrice ?? row.unit_price, 0);

  const lineTotal =
    typeof row.price === "number"
      ? Math.max(0, row.price)
      : typeof row.line_total === "number"
        ? Math.max(0, row.line_total)
        : round2(qty * Math.max(0, unitPrice));

  const splitModeRaw = typeof row.splitMode === "string" ? row.splitMode : "equal";
  const splitMode =
    splitModeRaw === "equal" || splitModeRaw === "single" || splitModeRaw === "shared"
      ? splitModeRaw
      : "equal";

  const assignedParticipantIdsRaw = Array.isArray(row.assignedParticipantIds)
    ? row.assignedParticipantIds
    : [];

  const assignedParticipantIds = assignedParticipantIdsRaw
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter((value) => mongoose.Types.ObjectId.isValid(value))
    .map((value) => new mongoose.Types.ObjectId(value));

  return {
    items: itemName,
    qty,
    unitPrice: round2(Math.max(0, unitPrice)),
    price: round2(lineTotal),
    splitMode,
    assignedParticipantIds,
  };
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ billId: string }> },
) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const { billId } = await ctx.params;
  if (!isObjectIdString(billId)) {
    return NextResponse.json({ ok: false, error: "ไม่พบบิลนี้" }, { status: 404 });
  }

  await connectMongoDB();

  const billDoc = await Bill.findById(billId).lean();
  if (!billDoc) {
    return NextResponse.json({ ok: false, error: "ไม่พบบิลนี้" }, { status: 404 });
  }

  const ownerId = String((billDoc as { createdBy?: unknown }).createdBy ?? "");
  const owner = ownerId && mongoose.Types.ObjectId.isValid(ownerId)
    ? await User.findById(ownerId).select("_id name email").lean()
    : null;

  return NextResponse.json({
    ok: true,
    bill: {
      ...billDoc,
      participants: withoutParts(billDoc.participants),
      id: String((billDoc as { _id: unknown })._id),
      total: (billDoc as { totalPrice?: number }).totalPrice ?? 0,
      trip: await adminTripOf(billDoc.tripId),
      owner: owner
        ? {
            id: String(owner._id),
            name: owner.name ?? null,
            email: owner.email ?? null,
          }
        : null,
    },
  });
}

// An admin removes a bill (spam, a duplicate, a user's request). The slips that
// paid it are freed, and the trail keeps what the bill was.
export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ billId: string }> },
) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const { billId } = await ctx.params;
  if (!isObjectIdString(billId)) {
    return NextResponse.json({ ok: false, error: "ไม่พบบิลนี้" }, { status: 404 });
  }

  await connectMongoDB();
  const billDoc = await Bill.findById(billId).lean<{
    title?: string;
    totalPrice?: number;
    createdBy?: unknown;
    participants?: unknown[];
    _id: unknown;
    tripId?: unknown;
    tripLock?: Date | null;
  } | null>();
  if (!billDoc) {
    return NextResponse.json({ ok: false, error: "ไม่พบบิลนี้" }, { status: 404 });
  }

  const locked = NextResponse.json({ ok: false, error: TRIP_LOCKED_TEXT }, { status: 409 });
  if (await isTripLocked(billDoc)) return locked;
  if ((await Bill.deleteOne({ _id: billId, tripLock: null })).deletedCount === 0) return locked;
  await SlipReference.deleteMany({ billId });
  await recordAudit({
    actor: { kind: "user", id: admin.id, email: admin.email },
    action: "ADMIN_BILL_DELETED",
    targetType: "bill",
    targetId: billId,
    meta: {
      title: billDoc.title ?? "",
      total: billDoc.totalPrice ?? 0,
      owner: String(billDoc.createdBy ?? ""),
      people: billDoc.participants?.length ?? 0,
    },
  });

  return NextResponse.json({ ok: true });
}

export async function PUT(
  req: Request,
  ctx: { params: Promise<{ billId: string }> },
) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const { billId } = await ctx.params;
  if (!isObjectIdString(billId)) {
    return NextResponse.json({ ok: false, error: "ไม่พบบิลนี้" }, { status: 404 });
  }

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isRecord(body)) {
    return NextResponse.json({ ok: false, error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  }

  const payload = body as BillUpdateBody;
  const update: Record<string, unknown> = {};

  if (typeof payload.title === "string") update.title = payload.title.trim();
  if (typeof payload.description === "string") update.description = payload.description;

  if (
    payload.splitType === "equal" ||
    payload.splitType === "percentage" ||
    payload.splitType === "personal"
  ) {
    update.splitType = payload.splitType;
  }

  if (
    payload.billStatus === "unpaid" ||
    payload.billStatus === "pending" ||
    payload.billStatus === "paid"
  ) {
    update.billStatus = payload.billStatus;
  }

  if (Array.isArray(payload.items)) {
    update.items = payload.items.map(normalizeItem);
  }
  if (typeof payload.totalPrice === "number" && Number.isFinite(payload.totalPrice)) {
    update.totalPrice = round2(payload.totalPrice);
  } else if (typeof payload.total === "number" && Number.isFinite(payload.total)) {
    update.totalPrice = round2(payload.total);
  }

  await connectMongoDB();

  const billDoc = await Bill.findById(billId);
  if (!billDoc) {
    return NextResponse.json({ ok: false, error: "ไม่พบบิลนี้" }, { status: 404 });
  }

  if (await isTripLocked(billDoc)) return NextResponse.json({ ok: false, error: TRIP_LOCKED_TEXT }, { status: 409 });

  // Items sent without a total keep what the bill's total has beyond its items
  // (a typed service charge or discount): only the items' own change moves it.
  if (update.items !== undefined && update.totalPrice === undefined) {
    const change = subtractSatang(itemsSatang(update.items as PricedItem[]), itemsSatang(billDoc.items as unknown as PricedItem[]));
    update.totalPrice = fromSatang(addSatang(toSatang(Number(billDoc.totalPrice) || 0), change));
  }

  // Participants: an admin corrects a name, an amount or a payment status of
  // the rows the bill has. A changed amount follows the same rule as in the
  // owner's edit. The rows themselves, and everything else on them
  // (the slip, who the row belongs to, when they paid), stay as stored:
  // writing the form's rows over them used to erase every slip on the bill.
  const stored = billDoc.participants as unknown as Array<{
    _id?: unknown;
    userId?: unknown;
    name: string;
    amount: number;
    paidAmount?: number;
    paymentStatus?: string;
    paidAt?: Date;
  }>;

  let moneyChanged = false;
  const dues: Array<{ userId?: unknown; dueBefore: number; due: number }> = [];
  if (Array.isArray(payload.participants)) {
    const keepsName = await keepDeletedName(stored);
    for (const raw of payload.participants) {
      if (!isRecord(raw) || typeof raw._id !== "string") continue;
      const row = stored.find((p) => String(p._id ?? "") === raw._id);
      if (!row) continue;

      if (typeof raw.name === "string" && raw.name.trim() && !keepsName.has(String(row.userId ?? ""))) {
        row.name = raw.name.trim().slice(0, 80);
      }
      const owners = isOwnerRow(row, billDoc.createdBy);
      const wasPaid = isParticipantPaid(row.paymentStatus);
      const dueBefore = paidAndDue(row, owners).due;
      if (typeof raw.amount === "number" && Number.isFinite(raw.amount) && raw.amount >= 0) {
        if (round2(raw.amount) !== round2(row.amount)) {
          moneyChanged = true;
          changeShare(row, round2(raw.amount), owners);
        }
      }
      // A status counts only when it differs from the stored one: a form that
      // sends the old status back must not undo what the new amount decided.
      const marks = raw.paymentStatus === "unpaid" ? wasPaid : (raw.paymentStatus === "paid" || raw.paymentStatus === "pending") && !wasPaid;
      if (billDoc.tripId && marks) return NextResponse.json({ ok: false, error: TRIP_BILL_TEXT }, { status: 409 });
      if (raw.paymentStatus === "paid" || raw.paymentStatus === "pending") {
        if (wasPaid) reconcilePaid(row, owners);
        else markPaidByHand(row, owners);
      } else if (raw.paymentStatus === "unpaid" && wasPaid) {
        markUnpaidByHand(row, owners);
      }
      dues.push({ userId: row.userId, dueBefore, due: paidAndDue(row, owners).due });
    }
    billDoc.markModified("participants");
  }

  const nextTotal = typeof update.totalPrice === "number" ? update.totalPrice : Number(billDoc.totalPrice) || 0;
  if (typeof update.totalPrice === "number" && round2(update.totalPrice) !== round2(Number(billDoc.totalPrice) || 0)) {
    moneyChanged = true;
  }
  // The lines and the parts of a bill with Charge lines would no longer add up
  // to its items, Shares and total.
  const splitChanged = update.splitType !== undefined && update.splitType !== billDoc.splitType;
  if (hasCharges(billDoc) && (moneyChanged || splitChanged || update.items !== undefined)) {
    return NextResponse.json({ ok: false, error: CHARGES_FIXED_ADMIN_TEXT }, { status: 409 });
  }
  // Checked only when an amount or the total changes: a name or a payment
  // status can be corrected on an older bill whose shares never added up.
  if (moneyChanged && !sharesMatchTotal(stored.map((p) => p.amount), nextTotal)) {
    return NextResponse.json(
      {
        ok: false,
        error: `ยอดของแต่ละคนรวมกันไม่เท่ากับยอดรวมของบิล (${nextTotal.toFixed(2)} บาท) กรุณาแก้ยอดของผู้ร่วมบิลให้ครบก่อนบันทึก`,
      },
      { status: 400 },
    );
  }

  if (await reopensForDeleted(dues, billDoc.createdBy)) {
    return NextResponse.json({ ok: false, error: DELETED_OWES_TEXT }, { status: 409 });
  }

  // The status always follows the participants; a status typed into the form
  // could disagree with who has actually paid.
  delete update.billStatus;
  billDoc.set(update);
  billDoc.billStatus = computeBillStatus(stored, billDoc.createdBy);
  if (!(await saveIfUnchanged(billDoc))) {
    return NextResponse.json({ ok: false, error: BILL_CHANGED_TEXT }, { status: 409 });
  }

  await recordAudit({
    actor: { kind: "user", id: admin.id, email: admin.email },
    action: "ADMIN_BILL_UPDATED",
    targetType: "bill",
    targetId: billId,
    meta: {
      title: billDoc.title,
      fields: [...Object.keys(update), ...(Array.isArray(payload.participants) ? ["participants"] : [])],
    },
  });

  const updated = billDoc.toObject();

  return NextResponse.json({
    ok: true,
    bill: {
      ...updated,
      participants: withoutParts(updated.participants),
      id: String((updated as { _id: unknown })._id),
      total: (updated as { totalPrice?: number }).totalPrice ?? 0,
    },
  });
}
