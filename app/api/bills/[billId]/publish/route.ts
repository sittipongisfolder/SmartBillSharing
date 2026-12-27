import { NextRequest, NextResponse } from "next/server";
import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import Bill from "@/models/bill";
import {
  applyEqualSplit,
  cleanItems,
  cleanMoney,
  itemsTotal,
  mergeParticipants,
  otherUserIds,
  notYetOnBill,
  resolveItems,
  settleStatuses,
  type StoredParticipant,
} from "@/lib/billDraft";
import { idOf } from "@/lib/billAccess";
import { computeBillStatus } from "@/lib/billStatus";
import { anyDeleted, checkShares, addableUserIds, keepDeletedName, openAccount, NO_ACCOUNT_TEXT,
  NOT_ADDABLE_TEXT, isSplitType, type SplitType } from "@/lib/billParticipants";
import { isObjectIdString, ownCloudinaryUrl } from "@/lib/validation";
import { notifyBillAddedYou, notifyBillCreatedOwner } from "@/lib/notify";
import { recordAudit } from "@/lib/audit";

type PublishBillBody = {
  title?: unknown;
  splitType?: unknown;
  description?: unknown;
  items?: unknown;
  participants?: unknown;
  totalPrice?: unknown;
  receiptImageUrl?: unknown;
  receiptImagePublicId?: unknown;
};

type RouteContext = { params: Promise<{ billId: string }> };

/** A stored subdocument as a plain object with its fields. */
function toPlain<T>(doc: T): T {
  const maybe = doc as unknown as { toObject?: () => T };
  return typeof maybe?.toObject === "function" ? maybe.toObject() : doc;
}

// Opening a draft: from here on people owe their shares, so this is where the
// shares are checked against the total.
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

    const body = (await req.json().catch(() => null)) as PublishBillBody | null;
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
      return NextResponse.json({ error: "ไม่มีสิทธิ์เปิดบิลนี้" }, { status: 403 });
    }

    if (draftBill.stage !== "draft") {
      return NextResponse.json({ error: "บิลนี้เปิดไปแล้ว" }, { status: 409 });
    }

    const me = await openAccount(ownerId);
    if (!me) return NextResponse.json({ error: NO_ACCOUNT_TEXT }, { status: 404 });

    const splitType: SplitType = isSplitType(body.splitType)
      ? body.splitType
      : (draftBill.splitType as SplitType);

    const title = String(body.title ?? "").trim().slice(0, 120);
    if (!title) {
      return NextResponse.json({ error: "กรุณากรอกชื่อบิล" }, { status: 400 });
    }

    const items = cleanItems(body.items);
    if (items.length === 0) {
      return NextResponse.json({ error: "กรุณาเพิ่มรายการอย่างน้อย 1 รายการ" }, { status: 400 });
    }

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

    if (merged.length < 2) {
      return NextResponse.json(
        { error: "ต้องมีผู้ร่วมบิลอย่างน้อย 2 คน" },
        { status: 400 },
      );
    }

    // A slot nobody joined cannot owe money: there is no one to ask.
    if (merged.some((p) => p.kind === "guest_placeholder")) {
      return NextResponse.json(
        {
          error:
            "ยังมี Guest ที่ยังไม่ได้เข้าร่วม ให้ Guest เปิดลิงก์เชิญให้ครบ หรือนำช่องที่ไม่ใช้ออกก่อนเปิดบิล",
        },
        { status: 400 },
      );
    }

    // Only people newly added are checked: those already stored stay.
    const others = notYetOnBill(otherUserIds(merged, ownerId), existing);
    const known = await addableUserIds(ownerId, others);
    if (others.some((id) => !known.has(id))) {
      return NextResponse.json({ error: NOT_ADDABLE_TEXT }, { status: 400 });
    }

    // One of those stored may have been deleted since: like the slot above,
    // there is no one to ask for that share.
    if (await anyDeleted(otherUserIds(merged, ownerId))) {
      return NextResponse.json(
        { error: "มีผู้ร่วมบิลที่บัญชีถูกลบไปแล้ว กรุณานำออกจากบิลก่อนเปิดบิล" },
        { status: 400 },
      );
    }

    const typedTotal = cleanMoney(body.totalPrice);
    const total = typedTotal > 0 ? typedTotal : itemsTotal(items);

    const shared = splitType === "equal" ? applyEqualSplit(merged, total) : merged;

    const check = checkShares(
      shared.map((p) => p.amount),
      total,
    );
    if (!check.ok) return NextResponse.json({ error: check.message }, { status: 400 });

    // A payment recorded while the bill was a draft was for another amount.
    // Its paidAmount goes too: mergeParticipants does not carry it over.
    const unpaidAgain = shared.map((p) => ({ ...p, paymentStatus: "unpaid" as const, paidAt: undefined }));
    const participants = settleStatuses(unpaidAgain, ownerId);

    const receiptImageUrl = ownCloudinaryUrl(body.receiptImageUrl);

    draftBill.set({
      title,
      description: String(body.description ?? "").trim().slice(0, 500),
      items: resolveItems(items, participants),
      totalPrice: total,
      splitType,
      participants,
      stage: "active",
      publishedAt: new Date(),
      billStatus: computeBillStatus(participants, ownerId),
      ...(receiptImageUrl ? { receiptImageUrl } : {}),
      ...(receiptImageUrl && typeof body.receiptImagePublicId === "string"
        ? { receiptImagePublicId: body.receiptImagePublicId.slice(0, 200) }
        : {}),
    });

    draftBill.set("draftExpiresAt", undefined);
    draftBill.markModified("participants");

    await draftBill.save();
    await recordAudit({
      actor: { kind: "user", id: ownerId, email: sessionUser.email ?? null },
      action: "BILL_PUBLISHED",
      targetType: "bill",
      targetId: billId,
      meta: { title, total, splitType, people: participants.length },
    });

    try {
      await notifyBillAddedYou({ billId: draftBill._id, actorUserId: ownerId });
    } catch (notifyError) {
      console.error("NOTIFY AFTER PUBLISH ERROR:", notifyError);
    }

    try {
      await notifyBillCreatedOwner({ billId: draftBill._id, ownerUserId: ownerId });
    } catch (notifyError) {
      console.error("NOTIFY OWNER AFTER PUBLISH ERROR:", notifyError);
    }

    return NextResponse.json({ ok: true, bill: draftBill });
  } catch (error) {
    if ((error as { name?: string } | null)?.name === "VersionError") {
      return NextResponse.json(
        { error: "บิลนี้เพิ่งเปลี่ยนจากที่อื่น เช่น มีคนเข้าร่วม หรือบันทึกจากอีกหน้าต่าง กรุณากดเปิดบิลอีกครั้ง" },
        { status: 409 },
      );
    }
    console.error("PUBLISH BILL ERROR:", error);
    return NextResponse.json({ error: "เปิดบิลไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
