import { NextRequest, NextResponse } from "next/server";
import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import Bill from "@/models/bill";
import {
  DRAFT_LIFETIME_MS,
  clampName,
  cleanItems,
  mergeParticipants,
  otherUserIds,
  receiptPhoto,
  resolveItems,
} from "@/lib/billDraft";
import { addableUserIds, goneMeanwhile, openAccount, NO_ACCOUNT_TEXT,
  NOT_ADDABLE_TEXT, isSplitType } from "@/lib/billParticipants";
import { defaultDraftTitle } from "@/lib/createBill/draft";
import { settleBillMoney } from "@/lib/billCharges";
import { isObjectIdString } from "@/lib/validation";
import { recordAudit } from "@/lib/audit";

type CreateDraftBillBody = {
  title?: unknown;
  splitType?: unknown;
  description?: unknown;
  items?: unknown;
  participants?: unknown;
  totalPrice?: unknown;
  chargeLines?: unknown;
  wholeBaht?: unknown;
  receiptImageUrl?: unknown;
  receiptImagePublicId?: unknown;
};

// A draft holds a bill while its owner is still filling it in, so guests can
// be invited before the bill is opened. Nobody owes anything on a draft.
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const ownerId = sessionUser.id;

    if (!isObjectIdString(ownerId)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as CreateDraftBillBody | null;

    if (!body || !isSplitType(body.splitType)) {
      return NextResponse.json({ error: "วิธีหารไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    const me = await openAccount(ownerId);
    if (!me?._id) {
      return NextResponse.json({ error: NO_ACCOUNT_TEXT }, { status: 404 });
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

    const money = settleBillMoney({
      body,
      splitType: body.splitType,
      items,
      participants: merged,
      ownerId,
      draft: true,
    });
    if (!money.ok) return NextResponse.json({ error: money.message }, { status: 400 });
    const { participants, totalPrice } = money;

    const now = new Date();

    const draftBill = await Bill.create({
      title: clampName(body.title) || defaultDraftTitle(now),
      items: resolveItems(items, participants),
      totalPrice,
      splitType: body.splitType,
      chargeLines: money.chargeLines,
      wholeBaht: money.wholeBaht,
      participants,
      description: String(body.description ?? "").trim().slice(0, 500),
      ...receiptPhoto(body),
      createdBy: ownerId,
      createdAt: now,
      stage: "draft",
      billStatus: "unpaid",
      draftExpiresAt: new Date(now.getTime() + DRAFT_LIFETIME_MS),
    });

    const gone = await goneMeanwhile(ownerId, others);
    if (gone) {
      await Bill.deleteOne({ _id: draftBill._id });
      return NextResponse.json({ error: gone.error }, { status: gone.status });
    }

    await recordAudit({
      actor: { kind: "user", id: ownerId, email: sessionUser.email ?? null },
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
