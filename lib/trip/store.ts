// A trip and its bills in the database (spec #154).
//
// The two are separate records and there is no transaction, so the order of the
// writes keeps them in step:
//  - A bill that joins is written first and the trip is read after it. When the
//    trip is no longer open, the bill is taken off again, unless the Summary has
//    locked it: then it was counted, and it stays.
//  - The Summary first shuts the trip ("summing"), then locks the bills, and
//    counts only locked ones. Locking raises each bill's version, so an edit
//    that was read before it cannot be saved (lib/billSave.ts).
//  - Whatever stops half way is put right by the next reader (healTrip).
import mongoose from "mongoose";
import { idOf } from "@/lib/billAccess";
import { isOwnerRow, paidAmountOf } from "@/lib/billStatus";
import { anyDeleted, DELETED_OWES_TEXT, friendsAmong, goneMeanwhile, MAX_PARTICIPANTS } from "@/lib/billParticipants";
import type { ShownChargeLine } from "@/lib/chargeView";
import { DELETED_USER_NAME } from "@/lib/deletedUser";
import { moneyOfPeople, transfersFor, type Transfer, type TripBillMoney } from "@/lib/trip/settle";
import { notifyTripClosed } from "@/lib/trip/notices";
import type { AdminTrip, TripBill, TripRow, TripView } from "@/lib/client/trip";
import { claimSlipReference } from "@/lib/slipWrite";
import { isObjectIdString } from "@/lib/validation";
import Bill from "@/models/bill";
import SlipReference from "@/models/slipReference";
import Trip, { type ITrip } from "@/models/trip";
import User from "@/models/user";

export type Refused = { ok: false; status: number; error: string };
const refused = (status: number, error: string): Refused => ({ ok: false, status, error });

export const NO_TRIP_TEXT = "ไม่พบทริปนี้";
/** Shown wherever a bill of a trip is about to be paid or marked by itself. */
export const TRIP_BILL_TEXT = "บิลนี้อยู่ในทริป จ่ายรวมกันครั้งเดียวตอนสรุปทริป";
export const TRIP_LOCKED_TEXT = "ทริปของบิลนี้สรุปยอดแล้ว จึงแก้หรือลบบิลไม่ได้";
export const NOT_ON_TRIP_TEXT = "ในบิลของทริป เลือกได้เฉพาะคนที่อยู่ในทริป";
const NOT_OPEN_TEXT = "ทริปนี้สรุปยอดแล้ว";

/** A Summary takes a second or two; one that is older has stopped half way. */
const SUMMING_STALE_MS = 60_000;

type StoredRow = { userId?: unknown; guestId?: unknown; kind?: string; name?: string; amount: number; paidAmount?: number; paymentStatus?: string };
type StoredBill = {
  _id: mongoose.Types.ObjectId;
  title: string;
  createdBy?: unknown;
  createdAt?: Date;
  totalPrice?: number;
  stage?: string;
  tripId?: unknown;
  tripLock?: Date | null;
  items?: Array<{ items: string; price: number }>;
  chargeLines?: ShownChargeLine[];
  receiptImageUrl?: string;
  participants?: StoredRow[];
  __v?: number | null;
};

const isOnTrip = (trip: Pick<ITrip, "people">, userId: string) => trip.people.some((id) => String(id) === userId);
const moneyOf = (bill: StoredBill): TripBillMoney => ({
  id: String(bill._id),
  title: bill.title,
  ownerId: idOf(bill.createdBy),
  shares: (bill.participants ?? []).map((p) => ({ userId: idOf(p.userId), amount: Number(p.amount) || 0 })),
});
const billsOf = (filter: object) => Bill.find(filter).sort({ createdAt: 1, _id: 1 }).lean<StoredBill[]>();

/** Opens the trip and then its bills again, for the Summary that began at `summingAt`. */
async function giveUpSummary(trip: Pick<ITrip, "_id" | "summingAt">): Promise<void> {
  const mine = await Trip.updateOne({ _id: trip._id, status: "summing", summingAt: trip.summingAt }, { $set: { status: "open" } });
  if (mine.modifiedCount === 1) await unlockBills(trip);
}

/** Takes off the locks of one Summary, never those of a later one. */
async function unlockBills(trip: Pick<ITrip, "_id" | "summingAt">): Promise<void> {
  await Bill.updateMany({ tripId: trip._id, tripLock: trip.summingAt }, { $unset: { tripLock: "" }, $inc: { __v: 1 } });
}

/** The trip as stored, once anything that stopped half way is put right. */
async function healTrip(tripId: string): Promise<ITrip | null> {
  if (!isObjectIdString(tripId)) return null;
  const trip = await Trip.findById(tripId).lean<ITrip>();
  if (trip?.status === "summing" && Date.now() - new Date(trip.summingAt ?? 0).getTime() > SUMMING_STALE_MS) {
    await giveUpSummary(trip);
    return Trip.findById(tripId).lean<ITrip>();
  }
  if (trip?.status === "summed" && trip.transfers.every((t) => t.status === "paid")) {
    await closeIfDone(tripId);
    return Trip.findById(tripId).lean<ITrip>();
  }
  return trip;
}

/** The trip when this person is on it; to everybody else it does not exist. */
export async function tripFor(tripId: string, userId: string): Promise<ITrip | null> {
  const trip = await healTrip(tripId);
  return trip && isOnTrip(trip, userId) ? trip : null;
}

/** Whether nothing on this bill can change. A lock left behind on an open trip is taken off. */
export async function isTripLocked(bill: { _id?: unknown; tripId?: unknown; tripLock?: Date | null }): Promise<boolean> {
  if (!bill.tripId || !bill.tripLock) return false;
  const trip = await healTrip(idOf(bill.tripId));
  if (trip && trip.status !== "open") return true;
  await Bill.updateOne({ _id: bill._id, tripLock: bill.tripLock }, { $unset: { tripLock: "" } });
  return false;
}

/** The people of a trip that takes bills, or why this person cannot put one on it. */
export async function peopleOfOpenTrip(tripId: string, userId: string): Promise<{ ok: true; people: Set<string> } | Refused> {
  const trip = await tripFor(tripId, userId);
  if (!trip) return refused(404, NO_TRIP_TEXT);
  if (trip.status !== "open") return refused(409, NOT_OPEN_TEXT);
  return { ok: true, people: new Set(trip.people.map(String)) };
}

/**
 * Asked after a bill was written with its trip: false when the trip was shut, or
 * lost somebody, in the meantime. The caller then takes the bill back with
 * `undo`, which tells how many it changed: none when the Summary has counted it.
 */
export async function staysOnTrip(billId: unknown, undo: (filter: object) => Promise<number>): Promise<boolean> {
  const bill = await Bill.findById(billId).select("tripId participants.userId").lean<StoredBill>();
  if (!bill?.tripId) return false;
  const on = (bill.participants ?? []).map((p) => new mongoose.Types.ObjectId(idOf(p.userId)));
  if (await Trip.exists({ _id: bill.tripId, status: "open", people: { $all: on } })) return true;
  return (await undo({ _id: billId, tripLock: null })) === 0;
}

/** Puts one's own opened bill on the trip. */
export async function joinTrip(tripId: string, billId: string, userId: string): Promise<{ ok: true; title: string } | Refused> {
  const open = await peopleOfOpenTrip(tripId, userId);
  if (!open.ok) return open;
  const bill = isObjectIdString(billId) ? await Bill.findById(billId).lean<StoredBill>() : null;
  if (!bill || idOf(bill.createdBy) !== userId) return refused(404, "ไม่พบบิลนี้ หรือไม่ใช่บิลของคุณ");
  const why = whyNotJoin(bill, open.people);
  if (why) return refused(409, why);

  const written = await Bill.updateOne(
    { _id: bill._id, __v: bill.__v ?? null, tripId: null },
    { $set: { tripId: new mongoose.Types.ObjectId(tripId) }, $unset: { tripLock: "" }, $inc: { __v: 1 } },
  );
  if (written.modifiedCount === 0) return refused(409, "บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาลองอีกครั้ง");
  const stays = await staysOnTrip(bill._id, async (filter) => (await Bill.updateOne(filter, { $unset: { tripId: "" }, $inc: { __v: 1 } })).modifiedCount);
  return stays ? { ok: true, title: bill.title } : refused(409, NOT_OPEN_TEXT);
}

/** Why an opened bill cannot be on a trip with these people; null when it can. */
export function whyNotJoin(bill: StoredBill, people: Set<string>): string | null {
  const rows = bill.participants ?? [];
  if (bill.stage === "draft") return "บิลนี้ยังเป็นฉบับร่าง เปิดบิลก่อนจึงจะใส่ในทริปได้";
  if (bill.tripId) return "บิลนี้อยู่ในทริปแล้ว";
  if (rows.some((p) => !idOf(p.userId))) return "บิลที่มี Guest ใส่ในทริปไม่ได้";
  if (rows.some((p) => !people.has(idOf(p.userId)))) return "ในบิลมีคนที่ไม่ได้อยู่ในทริป เพิ่มเขาเข้าทริปก่อน";
  if (rows.some((p) => !isOwnerRow(p, bill.createdBy) && paidAmountOf(p) > 0)) return "มีคนจ่ายบิลนี้แล้ว จึงใส่ในทริปไม่ได้";
  return null;
}

/** Takes one's own bill off the trip: from then on it is paid by itself. */
export async function leaveTrip(tripId: string, billId: string, userId: string): Promise<{ ok: true } | Refused> {
  if (!isObjectIdString(tripId) || !isObjectIdString(billId)) return refused(404, NO_TRIP_TEXT);
  const bill = await Bill.findOne({ _id: billId, tripId }).select("createdBy tripId tripLock").lean<StoredBill>();
  if (!bill || idOf(bill.createdBy) !== userId) return refused(404, "ไม่พบบิลนี้ หรือไม่ใช่บิลของคุณ");
  if (await isTripLocked(bill)) return refused(409, TRIP_LOCKED_TEXT);
  const written = await Bill.updateOne({ _id: billId, tripId, tripLock: null }, { $unset: { tripId: "" }, $inc: { __v: 1 } });
  return written.modifiedCount === 1 ? { ok: true } : refused(409, TRIP_LOCKED_TEXT);
}

const sameTransfers = (a: Transfer[], b: Transfer[]) => {
  const key = (t: Transfer) => `${t.from}>${t.to}:${Math.round(t.amount * 100)}`;
  return a.length === b.length && a.map(key).sort().join() === b.map(key).sort().join();
};

export type Summary = { ok: true; transfers: Transfer[]; closed: boolean } | (Refused & { changed?: true });

/**
 * Ends the trip with the Transfers its maker was shown. When the bills give
 * others by now, nothing is stored and `changed` says so.
 */
export async function summarize(tripId: string, makerId: string, shown: Transfer[]): Promise<Summary> {
  const found = await tripFor(tripId, makerId);
  if (!found) return refused(404, NO_TRIP_TEXT);
  if (String(found.makerId) !== makerId) return refused(403, "คนสร้างทริปเท่านั้นที่สรุปทริปได้");

  const trip = await Trip.findOneAndUpdate({ _id: tripId, status: "open" }, { $set: { status: "summing", summingAt: new Date() } }, { returnDocument: "after" }).lean<ITrip>();
  if (!trip) return refused(409, found.status === "summing" ? "กำลังสรุปทริปนี้อยู่ รอสักครู่แล้วลองอีกครั้ง" : NOT_OPEN_TEXT);
  try {
    await Bill.updateMany({ tripId: trip._id }, { $set: { tripLock: trip.summingAt }, $inc: { __v: 1 } });
    const bills = await billsOf({ tripId: trip._id, tripLock: trip.summingAt });
    if (bills.length === 0) {
      await giveUpSummary(trip);
      return refused(409, "ทริปนี้ยังไม่มีบิล");
    }
    const money = moneyOfPeople(bills.map(moneyOf), trip.people.map(String));
    const transfers = transfersFor(money);
    if (!sameTransfers(transfers, shown)) {
      await giveUpSummary(trip);
      return { ...refused(409, "มีบิลเปลี่ยนไประหว่างที่คุณตรวจ กรุณาดูยอดใหม่แล้วสรุปอีกครั้ง"), changed: true };
    }
    const stored = await Trip.updateOne(
      { _id: trip._id, status: "summing", summingAt: trip.summingAt },
      {
        $set: {
          status: "summed",
          summedAt: new Date(),
          transfers: transfers.map((t) => ({ _id: new mongoose.Types.ObjectId(), fromId: t.from, toId: t.to, amount: t.amount, status: "unpaid" })),
        },
        // Somebody a bill names was taken off the trip at the same moment: they are part of the sums.
        $addToSet: { people: { $each: money.filter((m) => m.paid > 0 || m.share > 0).map((m) => new mongoose.Types.ObjectId(m.userId)) } },
      },
    );
    if (stored.modifiedCount !== 1) return refused(409, "สรุปทริปไม่สำเร็จ กรุณาลองอีกครั้ง");
    return { ok: true, transfers, closed: transfers.length === 0 && (await closeIfDone(tripId)) };
  } catch (error) {
    await giveUpSummary(trip).catch(() => undefined);
    throw error;
  }
}

/** Opens a summed-up trip again, while no Transfer is confirmed. */
export async function reopen(tripId: string, makerId: string): Promise<{ ok: true } | Refused> {
  const found = await tripFor(tripId, makerId);
  if (!found) return refused(404, NO_TRIP_TEXT);
  if (String(found.makerId) !== makerId) return refused(403, "คนสร้างทริปเท่านั้นที่เปิดทริปกลับได้");
  if (await anyDeleted(found.people.map(String))) return refused(409, DELETED_OWES_TEXT);
  // Answers with the trip as it was: its own lock and Transfers are undone, never those of a later Summary.
  const was = await Trip.findOneAndUpdate(
    { _id: tripId, status: "summed", confirmedAt: null },
    { $set: { status: "open", transfers: [] }, $unset: { summedAt: "" } },
  ).lean<ITrip>();
  if (!was) {
    return refused(409, found.status === "open" ? "ทริปนี้ยังไม่ได้สรุป" : "มีคนโอนแล้ว จึงเปิดทริปกลับไม่ได้ ถ้าลืมบิลไหน ให้สร้างเป็นบิลแยก");
  }
  await unlockBills(was);
  // Nothing was ever confirmed, so a slip claimed by a check that broke off paid nothing.
  await SlipReference.deleteMany({ tripId: was._id, participantKey: { $in: was.transfers.map((t) => `transfer:${t._id}`) } });
  return { ok: true };
}

/**
 * Closes a summed-up trip whose Transfers are all confirmed: its bills are paid,
 * then the trip is closed. The bills go first, so a stop in between is finished
 * by the next reader. True for the one call that closed it.
 */
export async function closeIfDone(tripId: string): Promise<boolean> {
  const done = { _id: tripId, status: "summed" as const, "transfers.status": { $ne: "unpaid" as const } };
  const trip = await Trip.findOne(done).select("_id").lean();
  if (!trip) return false;
  const now = new Date();
  await Bill.updateMany(
    { tripId: trip._id, tripLock: { $ne: null }, billStatus: { $ne: "paid" } },
    [
      {
        $set: {
          billStatus: "paid",
          participants: {
            $map: {
              input: "$participants",
              as: "p",
              in: {
                $mergeObjects: [
                  "$$p",
                  { paymentStatus: "paid", paidAt: { $ifNull: ["$$p.paidAt", now] } },
                  // Nothing is counted on the Owner's own row (lib/billStatus.ts).
                  { $cond: [{ $eq: ["$$p.userId", "$createdBy"] }, {}, { paidAmount: "$$p.amount" }] },
                ],
              },
            },
          },
          __v: { $add: [{ $ifNull: ["$__v", 0] }, 1] },
        },
      },
    ],
    { updatePipeline: true },
  );
  const closed = await Trip.findOneAndUpdate(done, { $set: { status: "closed", closedAt: now } }).lean<ITrip>();
  // With nobody to pay, the Summary itself says that the trip is over.
  if (closed && closed.transfers.length > 0) await notifyTripClosed(closed);
  return closed !== null;
}

/** Confirms one Transfer. False when it is confirmed already, or the trip was opened again. */
export async function confirmTransfer(tripId: string, transferId: string, how: { byHand: true; byAdmin?: boolean } | { slip: NonNullable<ITrip["transfers"][number]["slip"]> }): Promise<boolean> {
  const set: Record<string, unknown> = { "transfers.$.status": "paid", "transfers.$.paidAt": new Date(), "transfers.$.byHand": "byHand" in how, "transfers.$.byAdmin": "byAdmin" in how && how.byAdmin === true, confirmedAt: new Date() };
  if ("slip" in how) set["transfers.$.slip"] = how.slip;
  const written = await Trip.updateOne({ _id: tripId, status: "summed", transfers: { $elemMatch: { _id: transferId, status: "unpaid" } } }, { $set: set });
  return written.modifiedCount === 1;
}

/**
 * Confirms one Transfer without a slip: the receiver's word, or an Admin's in
 * their place. Refused slips that did reach the receiver may be the money that
 * is meant, so those pay nothing else. A claim that fails is logged and does not
 * undo the word; asking again finishes it. False when it was confirmed already.
 */
export async function confirmByHand(tripId: string, transferId: string, byAdmin = false): Promise<boolean> {
  const written = await confirmTransfer(tripId, transferId, { byHand: true, byAdmin });
  // Read now: one may have been checked meanwhile. The slip route looks the other way round.
  try {
    const now = (await Trip.findById(tripId).lean<ITrip>())?.transfers.find((t) => String(t._id) === transferId);
    const meant = now?.status === "paid" && now.byHand ? (now.reached ?? []) : [];
    for (const reference of meant) await claimSlipReference(reference, tripId, `transfer:${transferId}`, "tripId");
  } catch (error) {
    console.error("Trip slip claim failed:", error instanceof Error ? error.name : "unknown");
  }
  return written;
}

/** The receiver takes a confirmation back, while the trip has another open Transfer. */
export async function unconfirmTransfer(tripId: string, transferId: string): Promise<boolean> {
  const written = await Trip.updateOne(
    {
      _id: tripId,
      status: "summed",
      $and: [
        { transfers: { $elemMatch: { _id: { $ne: transferId }, status: "unpaid" } } },
        { transfers: { $elemMatch: { _id: transferId, status: "paid" } } },
      ],
    },
    { $set: { "transfers.$[one].status": "unpaid" }, $unset: { "transfers.$[one].paidAt": "", "transfers.$[one].byHand": "", "transfers.$[one].byAdmin": "" } },
    { arrayFilters: [{ "one._id": new mongoose.Types.ObjectId(transferId) }] },
  );
  return written.modifiedCount === 1;
}

async function namesOf(ids: string[]): Promise<Map<string, { name: string; deleted: boolean }>> {
  const accounts = await User.find({ _id: { $in: ids.filter(isObjectIdString) } }).select("name deletedAt").lean<Array<{ _id: unknown; name?: string; deletedAt?: Date | null }>>();
  return new Map(accounts.map((u) => [String(u._id), { name: u.deletedAt ? DELETED_USER_NAME : (u.name ?? ""), deleted: Boolean(u.deletedAt) }]));
}

const shownStatus = (status: ITrip["status"]) => (status === "summing" ? "open" : status);

function billView(bill: StoredBill): TripBill {
  return {
    _id: String(bill._id),
    title: bill.title,
    ownerId: idOf(bill.createdBy),
    total: Number(bill.totalPrice) || 0,
    createdAt: new Date(bill.createdAt ?? 0).toISOString(),
    receiptImageUrl: bill.receiptImageUrl ?? "",
    chargeLines: bill.chargeLines ?? [],
    items: (bill.items ?? []).map((item) => ({ name: item.items, price: item.price })),
    shares: moneyOf(bill).shares,
  };
}

/** Everything one of its people sees of a trip. */
export async function viewTrip(trip: ITrip, meId: string): Promise<TripView> {
  const bills = await billsOf({ tripId: trip._id });
  const money = moneyOfPeople(bills.map(moneyOf), trip.people.map(String));
  const names = await namesOf(money.map((m) => m.userId));
  const status = shownStatus(trip.status);
  const transfers =
    status === "open"
      ? transfersFor(money).map((t, i) => ({ _id: `now-${i}`, ...t, status: "unpaid" as const, paidAt: null, byHand: false }))
      : trip.transfers.map((t) => ({
          _id: String(t._id),
          from: String(t.fromId),
          to: String(t.toId),
          amount: t.amount,
          status: t.status,
          paidAt: t.paidAt ? new Date(t.paidAt).toISOString() : null,
          byHand: Boolean(t.byHand),
          byAdmin: Boolean(t.byAdmin),
          ...(t.slip?.imageUrl && [String(t.fromId), String(t.toId)].includes(meId)
            ? { slip: { imageUrl: t.slip.imageUrl, verified: t.slip.verified, checkedAt: new Date(t.slip.checkedAt).toISOString() } }
            : {}),
        }));
  return {
    _id: String(trip._id),
    name: trip.name,
    status,
    makerId: String(trip.makerId),
    meId,
    people: money.map((m) => ({ userId: m.userId, name: names.get(m.userId)?.name || "ไม่ทราบชื่อ", ...(names.get(m.userId)?.deleted ? { deleted: true as const } : {}) })),
    bills: bills.map(billView),
    money,
    transfers,
    withoutTrip: bills.reduce((n, bill) => n + moneyOf(bill).shares.filter((s) => s.amount > 0 && s.userId !== idOf(bill.createdBy)).length, 0),
    summedAt: trip.summedAt ? new Date(trip.summedAt).toISOString() : null,
    canReopen: status === "summed" && String(trip.makerId) === meId && !trip.confirmedAt,
  };
}

/** Puts people an edit has just brought onto a bill back on the trip, should one have left it at that moment. */
export async function keepOnTrip(tripId: unknown, userIds: string[]): Promise<void> {
  await Trip.updateOne({ _id: tripId as mongoose.Types.ObjectId }, { $addToSet: { people: { $each: userIds.map((id) => new mongoose.Types.ObjectId(id)) } } });
}

/** What this person still has to transfer, over all their trips. */
export async function openTransfersFrom(userId: string): Promise<Array<{ amount: number; since: Date }>> {
  const trips = await Trip.find({ status: "summed", transfers: { $elemMatch: { fromId: userId, status: "unpaid" } } }).select("transfers summedAt").lean<ITrip[]>();
  return trips.flatMap((trip) =>
    trip.transfers.filter((t) => t.status === "unpaid" && String(t.fromId) === userId).map((t) => ({ amount: t.amount, since: new Date(trip.summedAt ?? 0) })),
  );
}

/** What an Admin's page of a bill says of its trip, its Transfers included. */
export async function adminTripOf(tripId: unknown): Promise<AdminTrip | null> {
  const trip = tripId ? await healTrip(idOf(tripId)) : null;
  if (!trip) return null;
  const names = await namesOf(trip.transfers.flatMap((t) => [String(t.fromId), String(t.toId)]));
  const nameOf = (id: unknown) => names.get(String(id))?.name || "ไม่ทราบชื่อ";
  return {
    _id: String(trip._id),
    name: trip.name,
    status: shownStatus(trip.status),
    transfers: trip.transfers.map((t) => ({
      _id: String(t._id),
      from: nameOf(t.fromId),
      to: nameOf(t.toId),
      amount: t.amount,
      paid: t.status === "paid",
      byHand: Boolean(t.byHand),
      byAdmin: Boolean(t.byAdmin),
      slip: t.slip?.imageUrl ? { imageUrl: t.slip.imageUrl, verified: t.slip.verified } : null,
    })),
  };
}

/** The trips this person is on, the newest first, each with their own money. */
export async function listTrips(meId: string): Promise<TripRow[]> {
  const trips = await Trip.find({ people: meId }).sort({ createdAt: -1 }).lean<ITrip[]>();
  const bills = await billsOf({ tripId: { $in: trips.map((t) => t._id) } });
  const names = await namesOf(trips.flatMap((t) => t.transfers.flatMap((x) => [String(x.fromId), String(x.toId)])));
  return trips.map((trip) => {
    const own = bills.filter((bill) => idOf(bill.tripId) === String(trip._id));
    const status = shownStatus(trip.status);
    return {
      _id: String(trip._id),
      name: trip.name,
      status,
      people: trip.people.length,
      bills: own.length,
      createdAt: new Date(trip.createdAt).toISOString(),
      net: moneyOfPeople(own.map(moneyOf), [meId])[0]?.net ?? 0,
      transfers:
        status === "open"
          ? []
          : trip.transfers
              .filter((t) => [String(t.fromId), String(t.toId)].includes(meId))
              .map((t) => {
                const sends = String(t.fromId) === meId;
                const otherId = String(sends ? t.toId : t.fromId);
                return { _id: String(t._id), amount: t.amount, status: t.status, sends, otherId, otherName: names.get(otherId)?.name ?? "" };
              }),
    };
  });
}

/** The first name that is not empty, cut to what the model takes. */
export const cleanTripName = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 80) : "");

const NOT_FRIENDS_TEXT = "เพิ่มเข้าทริปได้เฉพาะเพื่อน ส่งคำขอเป็นเพื่อนก่อนแล้วลองใหม่";

export async function createTrip(name: string, makerId: string, friends: string[]): Promise<{ ok: true; trip: ITrip } | Refused> {
  const others = [...new Set(friends)].filter((id) => id !== makerId);
  if (others.length + 1 > MAX_PARTICIPANTS) return refused(400, "คนในทริปมากเกินไป");
  const allowed = await friendsAmong(makerId, others);
  if (others.some((id) => !allowed.has(id))) return refused(400, NOT_FRIENDS_TEXT);
  const trip = await Trip.create({ name, makerId, people: [makerId, ...others] });
  // An account can be erased between the check and the write.
  const gone = await goneMeanwhile(makerId, others);
  if (gone) {
    await Trip.deleteOne({ _id: trip._id });
    return refused(gone.status, gone.error);
  }
  return { ok: true, trip: trip.toObject() as ITrip };
}

/** Adds the maker's friends. Answers with those who were not on the trip before. */
export async function addPeople(trip: ITrip, makerId: string, ids: string[]): Promise<{ ok: true; added: string[] } | Refused> {
  const added = [...new Set(ids)].filter((id) => !isOnTrip(trip, id));
  if (added.length === 0) return { ok: true, added };
  if (trip.people.length + added.length > MAX_PARTICIPANTS) return refused(400, "คนในทริปมากเกินไป");
  const allowed = await friendsAmong(makerId, added);
  if (added.some((id) => !allowed.has(id))) return refused(400, NOT_FRIENDS_TEXT);
  const people = added.map((id) => new mongoose.Types.ObjectId(id));
  const written = await Trip.updateOne({ _id: trip._id, status: "open" }, { $addToSet: { people: { $each: people } } });
  if (written.matchedCount === 0) return refused(409, NOT_OPEN_TEXT);
  if (await anyDeleted(added)) {
    await Trip.updateOne({ _id: trip._id }, { $pull: { people: { $in: people } } });
    return refused(400, NOT_FRIENDS_TEXT);
  }
  return { ok: true, added };
}

const ON_A_BILL_TEXT = "ยังอยู่ในบิลของทริป เอาออกจากบิลก่อน";

/** Takes a person off the trip: only while they are on none of its bills. */
export async function removePerson(trip: ITrip, userId: string): Promise<{ ok: true } | Refused> {
  if (String(trip.makerId) === userId) return refused(409, "คนสร้างทริปออกจากทริปไม่ได้");
  if (!isOnTrip(trip, userId)) return refused(404, "ไม่พบคนนี้ในทริป");
  if (await isOnABill(trip._id, userId)) return refused(409, ON_A_BILL_TEXT);
  const person = new mongoose.Types.ObjectId(userId);
  const written = await Trip.updateOne({ _id: trip._id, status: "open" }, { $pull: { people: person } });
  if (written.matchedCount === 0) return refused(409, NOT_OPEN_TEXT);
  // A bill with them was written at the same moment.
  if (await isOnABill(trip._id, userId)) {
    await keepOnTrip(trip._id, [userId]);
    return refused(409, ON_A_BILL_TEXT);
  }
  return { ok: true };
}

/** Deletes a trip that holds no bill. */
export async function deleteTrip(trip: ITrip): Promise<{ ok: true } | Refused> {
  const holds = refused(409, "ทริปนี้ยังมีบิล เอาบิลออกหรือลบบิลก่อน");
  if (trip.status !== "open") return refused(409, NOT_OPEN_TEXT);
  if (await Bill.exists({ tripId: trip._id })) return holds;
  // Shut first: a bill that comes in now is taken back by staysOnTrip.
  const shut = await Trip.findOneAndUpdate({ _id: trip._id, status: "open" }, { $set: { status: "summing", summingAt: new Date() } }, { returnDocument: "after" }).lean<ITrip>();
  if (!shut) return refused(409, NOT_OPEN_TEXT);
  if (await Bill.exists({ tripId: trip._id })) {
    await giveUpSummary(shut);
    return holds;
  }
  await Trip.deleteOne({ _id: trip._id });
  return { ok: true };
}

/** One's own opened bills that are on no trip, with the reason where one cannot join this one. */
export async function joinableBills(trip: ITrip, userId: string): Promise<Array<{ _id: string; title: string; total: number; why: string | null }>> {
  const bills = await Bill.find({ createdBy: userId, stage: { $ne: "draft" }, tripId: null, billStatus: { $ne: "paid" } }).sort({ createdAt: -1 }).limit(50).lean<StoredBill[]>();
  const people = new Set(trip.people.map(String));
  return bills.map((bill) => ({ _id: String(bill._id), title: bill.title, total: Number(bill.totalPrice) || 0, why: whyNotJoin(bill, people) }));
}

/** Whether somebody is on one of the trip's bills. */
export const isOnABill = async (tripId: mongoose.Types.ObjectId, userId: string): Promise<boolean> =>
  Boolean(await Bill.exists({ tripId, $or: [{ createdBy: userId }, { "participants.userId": userId }] }));

