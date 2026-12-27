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
  notYetOnBill,
  receiptPhoto,
  resolveItems,
  type StoredParticipant,
} from "@/lib/billDraft";
import { idOf } from "@/lib/billAccess";
import { addableUserIds, keepDeletedName, openAccount, NO_ACCOUNT_TEXT,
  NOT_ADDABLE_TEXT, isSplitType, type SplitType } from "@/lib/billParticipants";
import { defaultDraftTitle } from "@/lib/createBill/draft";
import { settleBillMoney } from "@/lib/billCharges";
import { isObjectIdString } from "@/lib/validation";

type UpdateDraftBillBody = {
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

type RouteContext = { params: Promise<{ billId: string }> };

/** A stored subdocument as a plain object with its fields. */
function toPlain<T>(doc: T): T {
  const maybe = doc as unknown as { toObject?: () => T };
  return typeof maybe?.toObject === "function" ? maybe.toObject() : doc;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const ownerId = sessionUser.id;

    if (!isObjectIdString(ownerId)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { billId } = await context.params;
    if (!isObjectIdString(billId)) {
      return NextResponse.json({ error: "ไม่พบบิลนี้" }, { status: 404 });
    }

    const body = (await req.json().catch(() => null)) as UpdateDraftBillBody | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    const draftBill = await Bill.findById(billId);
    if (!draftBill) {
      return NextResponse.json(
        { error: "ไม่พบฉบับร่างนี้ อาจหมดอายุแล้ว กรุณาเริ่มสร้างบิลใหม่" },
        { status: 404 },
      );
    }

    if (idOf(draftBill.createdBy) !== ownerId) {
      return NextResponse.json({ error: "ไม่มีสิทธิ์แก้บิลนี้" }, { status: 403 });
    }

    if (draftBill.stage !== "draft") {
      return NextResponse.json({ error: "บิลนี้เปิดแล้ว แก้เป็นฉบับร่างไม่ได้" }, { status: 409 });
    }

    const me = await openAccount(ownerId);
    if (!me) return NextResponse.json({ error: NO_ACCOUNT_TEXT }, { status: 404 });

    const splitType: SplitType = isSplitType(body.splitType)
      ? body.splitType
      : (draftBill.splitType as SplitType);

    const items = cleanItems(body.items);

    const existing = ((draftBill.participants as unknown as StoredParticipant[]) ?? []).map((p) => toPlain(p));

    const merged = mergeParticipants({
      body: body.participants,
      existing,
      ownerId,
      ownerName: me.name ?? "",
      keepsName: await keepDeletedName(existing),
    });
    if (!merged) {
      return NextResponse.json({ error: "ผู้ร่วมบิลมากเกินไป" }, { status: 400 });
    }

    // Only people newly added are checked: those already stored stay.
    const others = notYetOnBill(otherUserIds(merged, ownerId), existing);
    const known = await addableUserIds(ownerId, others);
    if (others.some((id) => !known.has(id))) {
      return NextResponse.json({ error: NOT_ADDABLE_TEXT }, { status: 400 });
    }

    const money = settleBillMoney({
      body,
      splitType,
      items,
      participants: merged,
      ownerId,
      draft: true,
    });
    if (!money.ok) return NextResponse.json({ error: money.message }, { status: 400 });
    const { participants, totalPrice } = money;

    draftBill.set({
      title: clampName(body.title) || clampName(draftBill.title) || defaultDraftTitle(),
      description: String(body.description ?? "").trim().slice(0, 500),
      items: resolveItems(items, participants),
      totalPrice,
      splitType,
      // Undefined takes the stored ones away: the body is the whole draft.
      chargeLines: money.chargeLines,
      wholeBaht: money.wholeBaht,
      ...receiptPhoto(body),
      participants,
      // Nobody owes anything until the bill is opened.
      billStatus: "unpaid",
      draftExpiresAt: new Date(Date.now() + DRAFT_LIFETIME_MS),
    });

    draftBill.markModified("participants");
    await draftBill.save();

    return NextResponse.json({ ok: true, bill: draftBill });
  } catch (error) {
    if ((error as { name?: string } | null)?.name === "VersionError") {
      return NextResponse.json(
        { error: "บิลนี้เพิ่งเปลี่ยนจากที่อื่น เช่น มีคนเข้าร่วม หรือบันทึกจากอีกหน้าต่าง กรุณาลองอีกครั้ง" },
        { status: 409 },
      );
    }
    console.error("UPDATE DRAFT BILL ERROR:", error);
    return NextResponse.json({ error: "บันทึกฉบับร่างไม่สำเร็จ" }, { status: 500 });
  }
}
