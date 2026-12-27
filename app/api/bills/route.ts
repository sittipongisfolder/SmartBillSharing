import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { requireUser, isSessionUser } from "@/lib/adminAuth";
import Bill from "@/models/bill";
import { connectMongoDB } from "@/lib/mongodb";
import { notifyBillAddedYou, notifyBillCreatedOwner } from "@/lib/notify";
import { redactSlipsForViewer } from "@/lib/billAccess";
import { computeBillStatus, type BillStatus } from "@/lib/billStatus";
import {
  MAX_ITEMS,
  MAX_PARTICIPANTS,
  checkShares,
  addableUserIds,
  goneMeanwhile,
  NOT_ADDABLE_TEXT,
  isSplitType,
} from "@/lib/billParticipants";
import { parseMoney, splitEqually, toSatang } from "@/lib/money";
import { isObjectIdString, ownCloudinaryUrl } from "@/lib/validation";
import { recordAudit } from "@/lib/audit";
import { cleanQtyAndUnitPrice } from "@/lib/billDraft";

type ParticipantPaymentStatus = "unpaid" | "paid";
type ItemSplitMode = "equal" | "single" | "shared";

interface CreateBillBody {
  title?: unknown;
  items?: Array<{
    items?: unknown;
    qty?: unknown;
    unit_price?: unknown;
    price?: unknown;
    splitMode?: unknown;
    assignedParticipantKeys?: unknown;
  }>;
  totalPrice?: unknown;
  splitType?: unknown;
  participants?: Array<{ userId?: unknown; name?: unknown; amount?: unknown }>;
  description?: unknown;
  receiptImageUrl?: unknown;
  receiptImagePublicId?: unknown;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// The caller's own bills only: the ones they created or take part in.
export async function GET() {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const sessionUserId = sessionUser.id;

    if (!isObjectIdString(sessionUserId)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await connectMongoDB();

    const me = new mongoose.Types.ObjectId(sessionUserId);

    const bills = await Bill.find({
      stage: { $ne: "draft" },
      $or: [{ createdBy: me }, { "participants.userId": me }],
    })
      .populate("createdBy", "name email")
      .populate("participants.userId", "name email")
      .sort({ createdAt: -1 })
      .lean();

    const mapped = bills.map((b) => {
      const bill = b as unknown as {
        billStatus?: BillStatus;
        participants?: Array<{ userId?: unknown; paymentStatus?: unknown; slipInfo?: unknown }>;
        createdBy?: unknown;
      };

      return redactSlipsForViewer(
        {
          ...(b as { createdBy?: unknown; participants?: Array<{ userId?: unknown; slipInfo?: unknown }> }),
          billStatus: bill.billStatus ?? computeBillStatus(bill.participants, bill.createdBy),
        },
        sessionUserId,
      );
    });

    return NextResponse.json({ bills: mapped }, { status: 200 });
  } catch (error) {
    console.error("❌ Error fetching bills:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

// A bill made in one step, without a draft. Registered users only: a guest
// joins through a draft's invite link.
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const userId = sessionUser.id;
    if (!isObjectIdString(userId)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as CreateBillBody | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
    if (!title) return NextResponse.json({ error: "กรุณากรอกชื่อบิล" }, { status: 400 });

    if (!isSplitType(body.splitType)) {
      return NextResponse.json({ error: "วิธีหารไม่ถูกต้อง" }, { status: 400 });
    }
    const splitType = body.splitType;

    // One row per account; a row naming something that is not an id is dropped.
    const seen = new Set<string>();
    const rawParticipants = (Array.isArray(body.participants) ? body.participants : [])
      .map((p) => ({
        userId: typeof p?.userId === "string" ? p.userId.trim() : "",
        name: typeof p?.name === "string" ? p.name.trim().slice(0, 80) : "",
        amount: parseMoney(p?.amount),
      }))
      .filter((p) => {
        if (!isObjectIdString(p.userId) || !p.name || seen.has(p.userId)) return false;
        seen.add(p.userId);
        return true;
      });

    // The owner is always on their own bill.
    if (!seen.has(userId)) {
      rawParticipants.unshift({
        userId,
        name: (sessionUser.name ?? "").trim().slice(0, 80) || "เจ้าของบิล",
        amount: 0,
      });
    }

    if (rawParticipants.length < 2) {
      return NextResponse.json({ error: "ต้องมีผู้ร่วมบิลอย่างน้อย 2 คน" }, { status: 400 });
    }
    if (rawParticipants.length > MAX_PARTICIPANTS) {
      return NextResponse.json({ error: "ผู้ร่วมบิลมากเกินไป" }, { status: 400 });
    }

    await connectMongoDB();

    const known = await addableUserIds(userId, rawParticipants.map((p) => p.userId));
    if (rawParticipants.some((p) => !known.has(p.userId))) {
      return NextResponse.json({ error: NOT_ADDABLE_TEXT }, { status: 400 });
    }

    const participants = rawParticipants.map((p) => ({
      _id: new mongoose.Types.ObjectId(),
      kind: "user" as const,
      userId: p.userId,
      name: p.name,
      amount: p.amount,
      paymentStatus: "unpaid" as ParticipantPaymentStatus,
      paidAt: undefined as Date | undefined,
    }));

    const participantIdByUserId = new Map(participants.map((p) => [p.userId, String(p._id)]));

    const rawItems = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
    const items = rawItems
      .map((it) => {
        const name = typeof it?.items === "string" ? it.items.trim().slice(0, 120) : "";
        const price = parseMoney(it?.price);
        if (!name || !(price > 0)) return null;

        const splitMode: ItemSplitMode =
          it?.splitMode === "single" || it?.splitMode === "shared" ? it.splitMode : "equal";
        const keys = Array.isArray(it?.assignedParticipantKeys) ? it.assignedParticipantKeys : [];
        const assignedParticipantIds = keys
          .map((key) =>
            typeof key === "string" && key.startsWith("user:")
              ? (participantIdByUserId.get(key.slice(5)) ?? null)
              : null,
          )
          .filter((id): id is string => id !== null);

        return { items: name, ...cleanQtyAndUnitPrice(it), price, splitMode, assignedParticipantIds };
      })
      .filter((it): it is NonNullable<typeof it> => it !== null);

    if (items.length === 0) {
      return NextResponse.json({ error: "กรุณาเพิ่มรายการอย่างน้อย 1 รายการ" }, { status: 400 });
    }

    const itemsTotal = round2(items.reduce((sum, it) => sum + it.price, 0));
    const givenTotal = parseMoney(body.totalPrice);
    const total = givenTotal > 0 ? givenTotal : itemsTotal;

    if (splitType === "equal") {
      // The server works an equal split out itself, so it always adds up.
      const shares = splitEqually(total, participants.length);
      participants.forEach((p, index) => {
        p.amount = shares[index] ?? 0;
      });
    }

    const check = checkShares(
      participants.map((p) => p.amount),
      total,
    );
    if (!check.ok) return NextResponse.json({ error: check.message }, { status: 400 });

    // The owner paid the shop, and a share of 0 owes nothing: both start paid.
    const now = new Date();
    for (const p of participants) {
      if (p.userId === userId || toSatang(p.amount) === 0) {
        p.paymentStatus = "paid";
        p.paidAt = now;
      }
    }

    const newBill = await Bill.create({
      title,
      items,
      totalPrice: total,
      splitType,
      participants,
      description: typeof body.description === "string" ? body.description.trim().slice(0, 500) : "",
      receiptImageUrl: ownCloudinaryUrl(body.receiptImageUrl),
      receiptImagePublicId:
        ownCloudinaryUrl(body.receiptImageUrl) && typeof body.receiptImagePublicId === "string"
          ? body.receiptImagePublicId.slice(0, 200)
          : undefined,
      createdBy: userId,
      createdAt: new Date(),
      publishedAt: new Date(),
      billStatus: computeBillStatus(participants, userId),
    });

    const gone = await goneMeanwhile(userId, participants.map((p) => p.userId));
    if (gone) {
      await Bill.deleteOne({ _id: newBill._id });
      return NextResponse.json({ error: gone.error }, { status: gone.status });
    }

    try {
      await recordAudit({
        actor: { kind: "user", id: userId, email: sessionUser.email ?? null },
        action: "BILL_CREATED",
        targetType: "bill",
        targetId: String(newBill._id),
        meta: { title, total, splitType, people: participants.length },
      });
      await notifyBillAddedYou({ billId: newBill._id, actorUserId: userId });
    } catch (err) {
      console.error("⚠️ notifyBillAddedYou failed:", err);
    }

    try {
      await notifyBillCreatedOwner({ billId: newBill._id, ownerUserId: userId });
    } catch (err) {
      console.error("⚠️ notifyBillCreatedOwner failed:", err);
    }

    return NextResponse.json({ message: "Bill created successfully", bill: newBill }, { status: 201 });
  } catch (error) {
    console.error("❌ Error creating bill:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
