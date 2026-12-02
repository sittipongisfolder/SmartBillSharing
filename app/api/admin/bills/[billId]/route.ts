import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import mongoose from "mongoose";

import { authOptions } from "@/lib/authOptions";
import { connectMongoDB } from "@/lib/mongodb";
import Bill from "@/models/bill";
import User from "@/models/user";
import { writeAuditLog } from "@/lib/audit";
import { computeBillStatus, isParticipantPaid } from "@/lib/billStatus";
import { sharesMatchTotal } from "@/lib/money";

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
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== "admin") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { billId } = await ctx.params;
  if (!mongoose.Types.ObjectId.isValid(billId)) {
    return NextResponse.json({ ok: false, error: "Invalid billId" }, { status: 400 });
  }

  await connectMongoDB();

  const billDoc = await Bill.findById(billId).lean();
  if (!billDoc) {
    return NextResponse.json({ ok: false, error: "Bill not found" }, { status: 404 });
  }

  const ownerId = String((billDoc as { createdBy?: unknown }).createdBy ?? "");
  const owner = ownerId && mongoose.Types.ObjectId.isValid(ownerId)
    ? await User.findById(ownerId).select("_id name email").lean()
    : null;

  return NextResponse.json({
    ok: true,
    bill: {
      ...billDoc,
      id: String((billDoc as { _id: unknown })._id),
      total: (billDoc as { totalPrice?: number }).totalPrice ?? 0,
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

export async function PUT(
  req: Request,
  ctx: { params: Promise<{ billId: string }> },
) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== "admin") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { billId } = await ctx.params;
  if (!mongoose.Types.ObjectId.isValid(billId)) {
    return NextResponse.json({ ok: false, error: "Invalid billId" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isRecord(body)) {
    return NextResponse.json({ ok: false, error: "Invalid body" }, { status: 400 });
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
    const normalizedItems = payload.items.map(normalizeItem);
    update.items = normalizedItems;
    update.totalPrice = round2(normalizedItems.reduce((sum, item) => sum + item.price, 0));
  } else if (typeof payload.totalPrice === "number" && Number.isFinite(payload.totalPrice)) {
    update.totalPrice = round2(payload.totalPrice);
  } else if (typeof payload.total === "number" && Number.isFinite(payload.total)) {
    update.totalPrice = round2(payload.total);
  }

  await connectMongoDB();

  const billDoc = await Bill.findById(billId);
  if (!billDoc) {
    return NextResponse.json({ ok: false, error: "Bill not found" }, { status: 404 });
  }

  // Participants: an admin corrects a name, an amount or a payment status of
  // the rows the bill has. The rows themselves, and everything else on them
  // (the slip, who the row belongs to, when they paid), stay as stored:
  // writing the form's rows over them used to erase every slip on the bill.
  const stored = billDoc.participants as unknown as Array<{
    _id?: unknown;
    userId?: unknown;
    name: string;
    amount: number;
    paymentStatus?: string;
    paidAt?: Date;
  }>;

  if (Array.isArray(payload.participants)) {
    for (const raw of payload.participants) {
      if (!isRecord(raw) || typeof raw._id !== "string") continue;
      const row = stored.find((p) => String(p._id ?? "") === raw._id);
      if (!row) continue;

      if (typeof raw.name === "string" && raw.name.trim()) row.name = raw.name.trim().slice(0, 80);
      if (typeof raw.amount === "number" && Number.isFinite(raw.amount) && raw.amount >= 0) {
        row.amount = round2(raw.amount);
      }
      if (raw.paymentStatus === "paid" || raw.paymentStatus === "pending") {
        if (!isParticipantPaid(row.paymentStatus) || !row.paidAt) row.paidAt = new Date();
        row.paymentStatus = "paid";
      } else if (raw.paymentStatus === "unpaid") {
        row.paymentStatus = "unpaid";
        row.paidAt = undefined;
      }
    }
    billDoc.markModified("participants");
  }

  const nextTotal = typeof update.totalPrice === "number" ? update.totalPrice : Number(billDoc.totalPrice) || 0;
  if (!sharesMatchTotal(stored.map((p) => p.amount), nextTotal)) {
    return NextResponse.json(
      {
        ok: false,
        error: `ยอดของแต่ละคนรวมกันไม่เท่ากับยอดรวมของบิล (${nextTotal.toFixed(2)} บาท) กรุณาแก้ยอดของผู้ร่วมบิลให้ครบก่อนบันทึก`,
      },
      { status: 400 },
    );
  }

  // The status always follows the participants; a status typed into the form
  // could disagree with who has actually paid.
  delete update.billStatus;
  billDoc.set(update);
  billDoc.billStatus = computeBillStatus(stored, billDoc.createdBy);
  await billDoc.save();

  try {
    await writeAuditLog({
      actorId: String((session.user as { id?: string }).id ?? ""),
      actorEmail: session.user.email ?? null,
      action: "BILL_UPDATED",
      targetType: "bill",
      targetId: billId,
      meta: { by: "admin", fields: [...Object.keys(update), ...(Array.isArray(payload.participants) ? ["participants"] : [])] },
    });
  } catch (auditError) {
    console.error("Audit log failed:", auditError);
  }

  const updated = billDoc.toObject();

  return NextResponse.json({
    ok: true,
    bill: {
      ...updated,
      id: String((updated as { _id: unknown })._id),
      total: (updated as { totalPrice?: number }).totalPrice ?? 0,
    },
  });
}
