import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/authOptions";
import { connectMongoDB } from "@/lib/mongodb";
import Bill from "@/models/bill";
import User from "@/models/user";
import {
  DRAFT_LIFETIME_MS,
  applyEqualSplit,
  clampName,
  cleanItems,
  cleanMoney,
  itemsTotal,
  mergeParticipants,
  otherUserIds,
  resolveItems,
} from "@/lib/billDraft";
import { MAX_BILL_TOTAL, addableUserIds,
  NOT_ADDABLE_TEXT, isSplitType } from "@/lib/billParticipants";
import { isObjectIdString } from "@/lib/validation";
import { recordAudit } from "@/lib/audit";

type CreateDraftBillBody = {
  title?: unknown;
  splitType?: unknown;
  description?: unknown;
  items?: unknown;
  participants?: unknown;
  totalPrice?: unknown;
};

// A draft holds a bill while its owner is still filling it in, so guests can
// be invited before the bill is opened. Nobody owes anything on a draft.
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    const ownerId = (session?.user as { id?: string } | undefined)?.id ?? "";

    if (!isObjectIdString(ownerId)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as CreateDraftBillBody | null;

    if (!body || !isSplitType(body.splitType)) {
      return NextResponse.json({ error: "วิธีหารไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    const me = await User.findById(ownerId).select("_id name").lean<{ _id: unknown; name?: string } | null>();
    if (!me?._id) {
      return NextResponse.json({ error: "ไม่พบบัญชีผู้ใช้" }, { status: 404 });
    }

    const items = cleanItems(body.items);

    const merged = mergeParticipants({
      body: body.participants,
      existing: [],
      ownerId,
      ownerName: me.name ?? "",
    });
    if (!merged) {
      return NextResponse.json({ error: "ผู้ร่วมบิลมากเกินไป" }, { status: 400 });
    }

    const others = otherUserIds(merged, ownerId);
    const known = await addableUserIds(ownerId, others);
    if (others.some((id) => !known.has(id))) {
      return NextResponse.json({ error: NOT_ADDABLE_TEXT }, { status: 400 });
    }

    const typedTotal = cleanMoney(body.totalPrice);
    const totalPrice = typedTotal > 0 ? typedTotal : itemsTotal(items);
    if (totalPrice > MAX_BILL_TOTAL) {
      return NextResponse.json({ error: "ยอดรวมสูงเกินกว่าที่ระบบรองรับ" }, { status: 400 });
    }

    const participants = body.splitType === "equal" ? applyEqualSplit(merged, totalPrice) : merged;

    const now = new Date();

    const draftBill = await Bill.create({
      title: clampName(body.title) || `บิลฉบับร่าง ${now.toLocaleDateString("th-TH")}`,
      items: resolveItems(items, participants),
      totalPrice,
      splitType: body.splitType,
      participants,
      description: String(body.description ?? "").trim().slice(0, 500),
      createdBy: ownerId,
      createdAt: now,
      stage: "draft",
      billStatus: "unpaid",
      draftExpiresAt: new Date(now.getTime() + DRAFT_LIFETIME_MS),
    });

    await recordAudit({
      actor: { kind: "user", id: ownerId, email: session?.user?.email ?? null },
      action: "BILL_CREATED",
      targetType: "bill",
      targetId: String(draftBill._id),
      meta: { title: draftBill.title, total: totalPrice, splitType: body.splitType, draft: true },
    });

    return NextResponse.json({ ok: true, bill: draftBill }, { status: 201 });
  } catch (error) {
    console.error("CREATE DRAFT BILL ERROR:", error);
    return NextResponse.json({ error: "บันทึกฉบับร่างไม่สำเร็จ" }, { status: 500 });
  }
}
