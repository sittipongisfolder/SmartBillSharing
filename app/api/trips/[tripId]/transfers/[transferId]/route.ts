import { NextRequest, NextResponse } from "next/server";
import { recordAudit, userActor } from "@/lib/audit";
import { anyDeleted, DELETED_OWES_TEXT } from "@/lib/billParticipants";
import { formatAmount } from "@/lib/money";
import { claimSlipReference, releaseSlipReference } from "@/lib/slipWrite";
import { notifyTransfer } from "@/lib/trip/notices";
import { onTransfer, refuse, type TripContext } from "@/lib/trip/route";
import { closeIfDone, confirmTransfer, unconfirmTransfer } from "@/lib/trip/store";
import Trip, { type ITrip } from "@/models/trip";
import User from "@/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = TripContext<{ tripId: string; transferId: string }>;

/** What the sender needs to pay: the sum and the receiver's account. */
export const GET = (_req: NextRequest, context: Context) =>
  onTransfer(context, async ({ trip, transfer, side }) => {
    if (side !== "sender") return refuse(403, "รายการนี้คนอื่นเป็นคนโอนให้คุณ");
    const payee = await User.findById(transfer.toId).select("name bank bankAccountNumber promptPayPhone").lean();
    return NextResponse.json({
      tripName: trip.name,
      amount: transfer.amount,
      paid: transfer.status === "paid",
      payee: { name: payee?.name ?? "", bank: payee?.bank ?? "", bankAccountNumber: payee?.bankAccountNumber ?? "", promptPayPhone: payee?.promptPayPhone ?? "" },
    });
  });

/** The receiver's word: `received` true, or false to take it back. */
export const PATCH = (req: NextRequest, context: Context) =>
  onTransfer(context, async ({ trip, transfer, side, user }) => {
    if (side !== "receiver") return refuse(403, "คนรับเงินเท่านั้นที่บันทึกได้");
    const received = ((await req.json().catch(() => null)) as { received?: unknown } | null)?.received;
    if (typeof received !== "boolean") return refuse(400, "ข้อมูลไม่ถูกต้อง");
    const [tripId, transferId, sender] = [String(trip._id), String(transfer._id), String(transfer.fromId)];
    if (!received && (await anyDeleted([sender]))) return refuse(409, DELETED_OWES_TEXT);

    const written = received ? await confirmTransfer(tripId, transferId, { byHand: true }) : await unconfirmTransfer(tripId, transferId);
    if (!written) {
      return refuse(409, received ? "รายการนี้ยืนยันไปแล้ว หรือทริปถูกเปิดกลับมาแก้" : "เปลี่ยนกลับไม่ได้ เพราะทริปโอนครบและจบแล้ว หรือรายการนี้ยังไม่ได้ยืนยัน");
    }
    // Refused slips that did reach the receiver may be the money they mean: those pay nothing else.
    // Read now: one may have been checked meanwhile. The slip route looks the other way round.
    if (received) {
      const now = (await Trip.findById(trip._id).lean<ITrip>())?.transfers.find((t) => String(t._id) === transferId);
      for (const reference of now?.reached ?? []) await claimSlipReference(reference, tripId, `transfer:${transferId}`, "tripId");
    } else {
      // The word is taken back, and with it what it said of those slips.
      for (const reference of transfer.reached ?? []) await releaseSlipReference(reference, tripId, `transfer:${transferId}`, "tripId");
    }
    await recordAudit({
      actor: userActor(user),
      action: received ? "TRIP_TRANSFER_PAID" : "TRIP_TRANSFER_UNPAID",
      targetType: "trip",
      targetId: tripId,
      meta: { title: trip.name, amount: transfer.amount, byHand: true },
    });
    const closed = received && (await closeIfDone(tripId));
    if (!closed) {
      await notifyTransfer(trip, sender, `${user.name ?? "ผู้รับเงิน"} ${received ? "ยืนยันว่าได้รับ" : "เปลี่ยนเป็นยังไม่ได้รับ"} ${formatAmount(transfer.amount)} บาทจากคุณ`);
    }
    return NextResponse.json({ ok: true, closed });
  });
