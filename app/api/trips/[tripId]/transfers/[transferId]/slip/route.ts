import { NextRequest, NextResponse } from "next/server";
import { recordAudit, userActor } from "@/lib/audit";
import { deleteByPublicId } from "@/lib/cloudinary";
import { formatAmount, toSatang } from "@/lib/money";
import { consumeRateLimit, minutesText, RATE_LIMITS } from "@/lib/rateLimit";
import { hasPayout, matchPayee, slipokCheckSlip, slipPredates, slipProblem, uploadSlipToCloudinary } from "@/lib/slipCheck";
import { claimSlipReference, findDuplicateSlipReference, releaseSlipReference } from "@/lib/slipWrite";
import { notifyTransfer } from "@/lib/trip/notices";
import { onTransfer, refuse, type TripContext } from "@/lib/trip/route";
import { closeIfDone, confirmTransfer } from "@/lib/trip/store";
import { bodyTooLarge, checkImageUpload } from "@/lib/validation";
import Trip, { type ITrip } from "@/models/trip";
import User from "@/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USED_TEXT = "สลิปนี้ถูกใช้ไปแล้ว ใช้สลิปซ้ำไม่ได้";
const PAID_TEXT = "รายการนี้โอนแล้ว";

/** The sender's slip: when it paid the receiver this sum since the Summary, the Transfer is confirmed. */
export const POST = (req: NextRequest, context: TripContext<{ tripId: string; transferId: string }>) =>
  onTransfer(context, async ({ trip, transfer, side, user }) => {
    if (side !== "sender") return refuse(403, "ส่งสลิปแทนคนอื่นไม่ได้");
    if (bodyTooLarge(req.headers.get("content-length"))) return refuse(413, "ไฟล์สลิปใหญ่เกินไป");
    const file = (await req.formData()).get("file");
    if (!(file instanceof File)) return refuse(400, "กรุณาแนบรูปสลิป");
    const fileCheck = checkImageUpload(file);
    if (!fileCheck.ok) return refuse(400, fileCheck.message);
    if (transfer.status === "paid") return refuse(409, PAID_TEXT);

    const [tripId, transferId] = [String(trip._id), String(transfer._id)];
    const payee = await User.findById(transfer.toId).select("name bankAccountNumber bankAccountName promptPayPhone").lean();
    if (!hasPayout(payee)) return refuse(409, "ผู้รับยังไม่ได้ตั้งบัญชีรับเงิน จึงตรวจสลิปไม่ได้ กรุณาแจ้งผู้รับให้บันทึกว่าได้รับเงินแทน");

    const limit = await consumeRateLimit(`slip:user:${user.id}`, RATE_LIMITS.slipCheckPerActor);
    if (!limit.allowed) return refuse(429, `ส่งสลิปถี่เกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}`);

    const slip = await slipokCheckSlip({ file });
    const problem = slipProblem(slip);
    if (problem) return refuse(problem.status, problem.message);
    const reference = (slip.transRef ?? "").trim();
    // Slips from before SlipReference existed are known only from the bills.
    if (await findDuplicateSlipReference(reference)) return refuse(409, USED_TEXT);

    const { accountMatched, nameDiffers, receiverMatched } = matchPayee(slip, payee);
    const amountMatched = typeof slip.amount === "number" && Number.isFinite(slip.amount) && toSatang(slip.amount) >= toSatang(transfer.amount);
    const tooOld = slipPredates(slip.transTimestamp, trip.summedAt);
    const verified = receiverMatched && amountMatched && !tooOld;

    const participantKey = `transfer:${transferId}`;
    const transferNow = async () => (await Trip.findById(trip._id).lean<ITrip>())?.transfers.find((t) => String(t._id) === transferId);

    // Stored before the slip is claimed: an upload can fail, and nothing may fail between the claim and the confirmation.
    const picture = await uploadSlipToCloudinary({ file, folder: `trips/${tripId}`, name: `${transferId}_${reference}` });
    const stored = { reference, checkedAt: new Date(), verified, ...picture };
    const claim = verified ? await claimSlipReference(reference, tripId, participantKey, "tripId") : false;
    /** No record will hold this picture, unless the same slip was sent here before. */
    const dropPicture = async () => {
      if ((await transferNow())?.slip?.publicId !== picture.publicId) await deleteByPublicId(picture.publicId);
    };
    if (verified && !claim) {
      await dropPicture();
      return refuse(409, USED_TEXT);
    }

    // Should this throw, the slip stays claimed for this Transfer: sent again, it passes.
    const confirmed = verified && (await confirmTransfer(tripId, transferId, { slip: stored }));
    if (!verified) {
      // Kept for the receiver to look at, never in place of one that paid.
      await Trip.updateOne(
        { _id: trip._id, status: "summed", transfers: { $elemMatch: { _id: transfer._id, status: "unpaid" } } },
        { $set: { "transfers.$.slip": stored } },
      );
      if (accountMatched && !tooOld) {
        // Noted also on a Transfer the receiver has just confirmed: then it is their money, and used.
        await Trip.updateOne({ _id: trip._id, "transfers._id": transfer._id }, { $addToSet: { "transfers.$.reached": reference } });
        const now = await transferNow();
        if (now?.status === "paid" && now.byHand) await claimSlipReference(reference, tripId, participantKey, "tripId");
      }
    }

    await recordAudit({
      actor: userActor(user),
      action: verified ? "SLIP_VERIFIED" : "SLIP_REJECTED",
      targetType: "trip",
      targetId: tripId,
      meta: { expected: transfer.amount, slipAmount: slip.amount ?? null, receiverMatched, nameDiffers, amountMatched, tooOld },
    });

    if (!verified) {
      const reason = nameDiffers
        ? "ชื่อบัญชีผู้รับในสลิปไม่ตรงกับชื่อบัญชีของผู้รับ"
        : !receiverMatched
          ? "บัญชีผู้รับในสลิปไม่ตรงกับผู้รับของทริป"
          : typeof slip.amount !== "number"
            ? "อ่านยอดเงินจากสลิปไม่ได้"
            : !amountMatched
              ? `ยอดในสลิปน้อยกว่ายอดที่ต้องโอน (${formatAmount(transfer.amount)} บาท)`
              : "สลิปนี้โอนก่อนวันที่สรุปทริป";
      return refuse(422, `สลิปไม่ผ่านการตรวจ: ${reason}`);
    }

    if (!confirmed) {
      const now = await transferNow();
      const paid = now?.status === "paid";
      // Confirmed meanwhile by the same slip sent twice, or by the receiver, who then meant this money: it stays used.
      if (!paid || !(now.byHand || now.slip?.reference === reference)) {
        if (claim === "new") await releaseSlipReference(reference, tripId, participantKey, "tripId");
        await dropPicture();
        return refuse(409, paid ? PAID_TEXT : "ทริปนี้ถูกเปิดกลับมาแก้ระหว่างตรวจสลิป กรุณาเก็บสลิปไว้ แล้วแจ้งผู้รับหลังสรุปใหม่");
      }
    }

    const closed = await closeIfDone(tripId);
    if (confirmed && !closed) await notifyTransfer(trip, String(transfer.toId), `${user.name ?? "เพื่อน"} โอนให้คุณ ${formatAmount(transfer.amount)} บาทแล้ว สลิปผ่านการตรวจ`);
    return NextResponse.json({ ok: true, message: "สลิปผ่านการตรวจแล้ว", closed });
  });
