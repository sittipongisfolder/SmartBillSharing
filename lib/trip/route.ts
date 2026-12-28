// What every trip route begins with: a User who is on the trip.
import { NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import { NO_TRIP_TEXT, tripFor, type Refused } from "@/lib/trip/store";
import type { ITrip, TripTransfer } from "@/models/trip";

type SessionUser = Extract<Awaited<ReturnType<typeof requireUser>>, { id: string }>;
export type TripCall = { trip: ITrip; user: SessionUser };

/** `message` too: the pay page reads that one. */
export const refuse = (status: number, error: string) => NextResponse.json({ ok: false, error, message: error }, { status });
export const refuseWith = ({ status, error }: Refused) => refuse(status, error);

type Params = { tripId: string; transferId?: string };
export type TripContext<P extends Params = { tripId: string }> = { params: Promise<P> };

/** Runs `answer` for a person on the trip of the address. To everybody else the trip does not exist. */
export async function onTrip(context: TripContext<Params>, answer: (call: TripCall) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user;
    await connectMongoDB();
    const trip = await tripFor((await context.params).tripId, user.id);
    return trip ? await answer({ trip, user }) : refuse(404, NO_TRIP_TEXT);
  } catch (error) {
    console.error("TRIP ERROR:", error);
    return refuse(500, "ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง");
  }
}

/** The same for one Transfer, and only for the two people it is between. */
export function onTransfer(
  context: TripContext<{ tripId: string; transferId: string }>,
  answer: (call: TripCall & { transfer: TripTransfer; side: "sender" | "receiver" }) => Promise<NextResponse>,
): Promise<NextResponse> {
  return onTrip(context, async (call) => {
    const { transferId } = await context.params;
    const transfer = call.trip.transfers.find((t) => String(t._id) === transferId);
    const side = transfer && String(transfer.fromId) === call.user.id ? "sender" : transfer && String(transfer.toId) === call.user.id ? "receiver" : null;
    return transfer && side ? answer({ ...call, transfer, side }) : refuse(404, "ไม่พบรายการโอนนี้");
  });
}
