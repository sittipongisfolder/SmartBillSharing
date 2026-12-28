// What people hear of a trip (spec #154). LINE only when somebody is added and
// at the Summary: the plan is 300 messages a month. Everything else is in the app.
import { idOf } from "@/lib/billAccess";
import { formatAmount } from "@/lib/money";
import { sendTripNotice } from "@/lib/notify";
import type { Transfer } from "@/lib/trip/settle";
import Bill from "@/models/bill";
import Trip, { type ITrip } from "@/models/trip";
import User from "@/models/user";

type TripRef = Pick<ITrip, "_id" | "name">;

/** A notice that fails never undoes what it tells of, nor stops the next person's. */
async function toEach(userIds: string[], send: (userId: string) => Promise<unknown>): Promise<void> {
  for (const userId of new Set(userIds)) {
    await send(userId).catch((error) => console.error("Trip notice failed:", error instanceof Error ? error.name : "unknown"));
  }
}

async function namesOf(ids: string[]): Promise<Map<string, string>> {
  const accounts = await User.find({ _id: { $in: ids } }).select("name").lean();
  return new Map(accounts.map((u) => [String(u._id), u.name]));
}

export async function notifyTripAdded(trip: TripRef, userIds: string[], makerName: string): Promise<void> {
  await toEach(userIds, (userId) =>
    sendTripNotice({
      tripId: String(trip._id),
      userId,
      type: "TRIP_ADDED",
      title: "คุณถูกเพิ่มเข้าทริป",
      message: `${makerName} เพิ่มคุณเข้าทริป "${trip.name}" ทุกบิลจะหักลบกันแล้วโอนครั้งเดียวตอนจบ`,
      line: true,
      // Taken off and put back: told once.
      once: true,
    }),
  );
}

/** A bill is on the trip now: its people hear of it, but not the one who put it there. */
export async function notifyTripBill(tripId: string, billId: unknown, actorId: string): Promise<void> {
  const [trip, bill] = await Promise.all([
    Trip.findById(tripId).select("name").lean<TripRef>(),
    Bill.findById(billId).select("title participants.userId").lean<{ title: string; participants?: Array<{ userId?: unknown }> }>(),
  ]);
  if (!trip || !bill) return;
  const people = (bill.participants ?? []).map((p) => idOf(p.userId)).filter((id) => id && id !== actorId);
  await toEach(people, (userId) =>
    sendTripNotice({
      tripId,
      userId,
      type: "TRIP_UPDATED",
      title: "มีบิลในทริป",
      message: `บิล "${bill.title}" อยู่ในทริป "${trip.name}" ยังไม่ต้องโอน จ่ายรวมครั้งเดียวตอนจบทริป`,
    }),
  );
}

/** Each person's own sum, once, at the Summary. */
export async function notifyTripSummed(trip: Pick<ITrip, "_id" | "name" | "people">, transfers: Transfer[]): Promise<void> {
  const people = trip.people.map(String);
  const names = await namesOf(people);
  await toEach(people, (userId) => {
    const lines = transfers.flatMap((t) =>
      t.from === userId
        ? [`โอน ${formatAmount(t.amount)} บาท ให้ ${names.get(t.to) ?? ""}`]
        : t.to === userId
          ? [`${formatAmount(t.amount)} บาท จาก ${names.get(t.from) ?? ""}`]
          : [],
    );
    const sum = transfers.length === 0 ? "ไม่มีใครต้องโอน ทริปจบแล้ว" : lines.length > 0 ? `${transfers.some((t) => t.from === userId) ? "คุณต้อง" : "คุณจะได้รับ "}${lines.join(" และ ")}` : "คุณไม่ต้องโอนและไม่ต้องรับเงิน";
    return sendTripNotice({
      tripId: String(trip._id),
      userId,
      type: "TRIP_SUMMED",
      title: "สรุปทริปแล้ว",
      message: `ทริป "${trip.name}" สรุปแล้ว ${sum}`,
      line: true,
    });
  });
}

export async function notifyTripReopened(trip: Pick<ITrip, "_id" | "name" | "people">, makerId: string): Promise<void> {
  await toEach(trip.people.map(String).filter((id) => id !== makerId), (userId) =>
    sendTripNotice({
      tripId: String(trip._id),
      userId,
      type: "TRIP_UPDATED",
      title: "ทริปถูกเปิดกลับมาแก้",
      message: `ทริป "${trip.name}" ถูกเปิดกลับมาแก้บิล ยังไม่ต้องโอน รอสรุปยอดใหม่`,
    }),
  );
}

/** The other side of a Transfer hears that it was confirmed, or taken back. */
export async function notifyTransfer(trip: TripRef, userId: string, message: string): Promise<void> {
  await toEach([userId], () =>
    sendTripNotice({ tripId: String(trip._id), userId, type: "TRIP_UPDATED", title: `ทริป "${trip.name}"`, message }),
  );
}

export async function notifyTripClosed(trip: Pick<ITrip, "_id" | "name" | "people">): Promise<void> {
  await toEach(trip.people.map(String), (userId) =>
    sendTripNotice({
      tripId: String(trip._id),
      userId,
      type: "TRIP_CLOSED",
      title: "ทริปจบแล้ว",
      message: `ทริป "${trip.name}" โอนครบทุกคนแล้ว ทุกบิลจ่ายครบ`,
    }),
  );
}
