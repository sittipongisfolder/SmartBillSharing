import { NextRequest, NextResponse } from "next/server";
import { recordAudit, userActor } from "@/lib/audit";
import { wasReminded, type RemindPerson } from "@/lib/client/remind";
import { peopleToRemind, remindAll, type RemindBill } from "@/lib/remind";
import { onTransfer, refuse, type TripCall, type TripContext } from "@/lib/trip/route";
import type { TripTransfer } from "@/models/trip";
import User from "@/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = TripContext<{ tripId: string; transferId: string }>;

/** The Transfer as a bill of its receiver with one person on it: the rules of a reminder are the same (#147). */
async function asBill({ trip, transfer }: TripCall & { transfer: TripTransfer }): Promise<RemindBill> {
  const sender = await User.findById(transfer.fromId).select("name").lean();
  const due = trip.status === "summed" ? transfer.amount : 0;
  return {
    _id: transfer._id,
    // A reopened trip gives its Transfers new ids: the limits are for the two people on this trip.
    remindKey: `${trip._id}:${transfer.fromId}>${transfer.toId}`,
    title: trip.name,
    payPath: `/trips/${trip._id}/pay/${transfer._id}`,
    createdBy: transfer.toId,
    participants: [{ userId: transfer.fromId, name: sender?.name ?? "", amount: due, paymentStatus: transfer.status }],
  };
}

const RECEIVER_ONLY = "คนรับเงินเท่านั้นที่ทวงได้";

export const GET = (_req: NextRequest, context: Context) =>
  onTransfer(context, async (call) => {
    if (call.side !== "receiver") return refuse(403, RECEIVER_ONLY);
    const people = (await peopleToRemind(await asBill(call))).map(({ userId, name, state }): RemindPerson => ({ userId, name, state }));
    return NextResponse.json({ people });
  });

export const POST = (_req: NextRequest, context: Context) =>
  onTransfer(context, async (call) => {
    if (call.side !== "receiver") return refuse(403, RECEIVER_ONLY);
    const results = await remindAll(await asBill(call), call.user.name ?? "เพื่อนของคุณ");
    if (results.length === 0) return refuse(409, "รายการนี้โอนแล้ว");
    if (results.some(wasReminded)) {
      await recordAudit({ actor: userActor(call.user), action: "PAYMENT_REMINDED", targetType: "trip", targetId: String(call.trip._id), meta: { people: 1 } });
    }
    return NextResponse.json({ results });
  });
