import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import Invite from "@/models/invite";
import Guest from "@/models/guest";
import Bill from "@/models/bill";
import { idOf } from "@/lib/billAccess";
import { resplitEqually, type StoredCharges, type StoredParts } from "@/lib/billCharges";
import { splitEqually } from "@/lib/money";
import { RATE_LIMITS, clientIp, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { issueAccessLink } from "@/lib/guestAccess";
import { isString } from "@/lib/typeGuards";
import { isObjectIdString } from "@/lib/validation";
import { recordAudit } from "@/lib/audit";
import { findUsableInvite } from "@/lib/inviteLookup";
import { ACCESS_LINK_LIFETIME_MS } from "@/lib/inviteExpiry";

export const runtime = "nodejs";

type ParticipantLike = {
  _id?: unknown;
  amount: number;
  parts?: StoredParts;
  userId?: unknown;
  guestId?: unknown;
  kind?: unknown;
  name?: string;
  paymentStatus?: string;
  joinedAt?: Date;
};

function clampName(name: string): string {
  return name.trim().replace(/\s+/g, " ").slice(0, 80);
}

type EqualDraft = StoredCharges & {
  splitType?: unknown;
  totalPrice: number;
  items: Array<{ price: number }>;
  createdBy?: unknown;
  participants: ParticipantLike[];
};

/**
 * While a bill is an equal-split draft, everyone's share follows the head count,
 * and with Charge lines so do the parts of it.
 */
function recalcEqualAmounts(bill: EqualDraft) {
  if (String(bill.splitType) !== "equal") return;
  const { participants } = bill;

  const ownerIndex = participants.findIndex((p) => idOf(p.userId) === idOf(bill.createdBy));
  const split = resplitEqually(bill, participants.length, ownerIndex);
  if (split) {
    bill.chargeLines = split.chargeLines;
    participants.forEach((p, index) => Object.assign(p, split.people[index]));
    return;
  }

  const shares = splitEqually(Number(bill.totalPrice) || 0, participants.length);
  participants.forEach((p, index) => {
    p.amount = shares[index] ?? 0;
    if (p.parts) p.parts = undefined;
  });
}

export async function POST(req: Request) {
  try {
    const limit = await consumeRateLimit(`guest-join:${clientIp(req.headers)}`, RATE_LIMITS.guestJoinPerIp);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `ลองหลายครั้งเกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}` },
        { status: 429 },
      );
    }

    const form = await req.formData();
    const tokenRaw = form.get("token");
    const displayNameRaw = form.get("displayName");

    if (!isString(tokenRaw) || !isString(displayNameRaw)) {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    const token = tokenRaw.trim();
    const displayName = clampName(displayNameRaw);

    if (!token || token.length > 200) {
      return NextResponse.json({ error: "ลิงก์เชิญไม่ถูกต้อง" }, { status: 400 });
    }

    if (displayName.length < 1) {
      return NextResponse.json({ error: "กรุณากรอกชื่อที่จะแสดงในบิล" }, { status: 400 });
    }

    await connectMongoDB();

    const invite = await findUsableInvite(token);

    if (!invite) {
      return NextResponse.json({ error: "ลิงก์เชิญนี้ใช้ไม่ได้หรือหมดอายุแล้ว" }, { status: 404 });
    }

    const bill = await Bill.findById(invite.billId);
    if (!bill) {
      return NextResponse.json(
        { error: "ไม่พบบิลนี้ อาจถูกลบหรือฉบับร่างหมดอายุแล้ว" },
        { status: 404 },
      );
    }

    const participantId = idOf(invite.participantId);
    if (!isObjectIdString(participantId)) {
      return NextResponse.json({ error: "ลิงก์เชิญไม่ถูกต้อง" }, { status: 400 });
    }

    const participants = bill.participants as unknown as ParticipantLike[];
    const slot = participants.find((p) => idOf(p._id) === participantId);

    if (!slot) {
      return NextResponse.json(
        { error: "เจ้าของบิลนำช่องนี้ออกจากบิลแล้ว" },
        { status: 404 },
      );
    }

    const redirectTo = (rawAccessToken: string) =>
      NextResponse.redirect(
        new URL(`/guest/access/${rawAccessToken}?inviteToken=${encodeURIComponent(token)}`, req.url),
        // 303: the browser opens the guest page with GET, never re-sending the form.
        303,
      );

    // Someone already joined through this invite: the link is theirs and takes
    // them back to their bill until they have paid.
    if (slot.kind === "guest" && slot.guestId) {
      if (slot.paymentStatus === "paid") {
        return NextResponse.json(
          { error: "ลิงก์นี้ใช้ไม่ได้แล้ว เพราะรายการนี้จ่ายเรียบร้อยแล้ว" },
          { status: 409 },
        );
      }

      if (!invite.guestId) {
        invite.guestId = slot.guestId as mongoose.Types.ObjectId;
        await invite.save();
      }
      return redirectTo(await issueAccessLink(slot.guestId as mongoose.Types.ObjectId, bill._id));
    }

    // A new guest can join only while the bill is a draft.
    if (bill.stage !== "draft") {
      return NextResponse.json(
        { error: "บิลนี้เปิดแล้ว จึงเข้าร่วมด้วยลิงก์เชิญนี้ไม่ได้" },
        { status: 409 },
      );
    }

    if (slot.kind !== "guest_placeholder" || slot.guestId) {
      return NextResponse.json({ error: "ช่องนี้มีคนเข้าร่วมแล้ว" }, { status: 409 });
    }

    // One invite, one person. The counter moves only if it is still below the
    // limit, so two people opening the link together cannot both get in.
    const claimed = await Invite.findOneAndUpdate(
      {
        _id: invite._id,
        revoked: false,
        $or: [{ maxUses: null }, { $expr: { $lt: ["$usedCount", "$maxUses"] } }],
      },
      { $inc: { usedCount: 1 } },
      { returnDocument: "after" },
    );

    if (!claimed) {
      return NextResponse.json({ error: "ช่องนี้มีคนเข้าร่วมแล้ว" }, { status: 409 });
    }

    const guest = await Guest.create({ displayName });

    slot.kind = "guest";
    slot.guestId = guest._id;
    slot.name = displayName;
    slot.joinedAt = new Date();
    slot.paymentStatus = "unpaid";

    recalcEqualAmounts(bill as unknown as EqualDraft);

    bill.markModified("participants");

    try {
      await bill.save();
    } catch (saveError) {
      // The join did not happen: give the place back and drop the guest.
      await Invite.updateOne({ _id: invite._id }, { $inc: { usedCount: -1 } }).catch(() => undefined);
      await Guest.deleteOne({ _id: guest._id }).catch(() => undefined);

      if ((saveError as { name?: string } | null)?.name === "VersionError") {
        return NextResponse.json(
          { error: "เจ้าของบิลกำลังแก้บิลอยู่พอดี กรุณากดเข้าร่วมอีกครั้ง" },
          { status: 409 },
        );
      }
      throw saveError;
    }

    // Once joined, the invite is this guest's way back to the bill: it lasts
    // as long as their own link does, not the week an unused invite gets.
    await Invite.updateOne(
      { _id: invite._id },
      { $set: { guestId: guest._id, expiresAt: new Date(Date.now() + ACCESS_LINK_LIFETIME_MS) } },
    );

    await recordAudit({
      actor: { kind: "guest", id: String(guest._id) },
      action: "GUEST_JOINED",
      targetType: "bill",
      targetId: String(bill._id),
      meta: { name: displayName },
    });

    return redirectTo(await issueAccessLink(guest._id, bill._id));
  } catch (error) {
    console.error("GUEST JOIN ERROR:", error);
    return NextResponse.json({ error: "เข้าร่วมบิลไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
