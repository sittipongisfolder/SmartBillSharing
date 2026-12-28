// A trip as its routes answer it and its screens show it (spec #154).

import type { ShownChargeLine } from "@/lib/chargeView";
import { addSatang, fromSatang, subtractSatang, toSatang } from "@/lib/money";

export type TripPerson = { userId: string; name: string; /** The account was erased. */ deleted?: true };
export type TripMoney = { userId: string; paid: number; share: number; net: number };

export type TripBill = {
  _id: string;
  title: string;
  ownerId: string;
  total: number;
  createdAt: string;
  receiptImageUrl: string;
  chargeLines: ShownChargeLine[];
  items: Array<{ name: string; price: number }>;
  shares: Array<{ userId: string; amount: number }>;
};

export type TripTransferView = {
  _id: string;
  from: string;
  to: string;
  amount: number;
  status: "unpaid" | "paid";
  paidAt: string | null;
  byHand: boolean;
  /** An Admin confirmed it in place of the receiver. */
  byAdmin?: boolean;
  /** For its sender and receiver only. */
  slip?: { imageUrl: string; verified: boolean; checkedAt: string };
};

/** The trip of a bill, on an Admin's page. */
export type AdminTrip = {
  _id: string;
  name: string;
  status: "open" | "summed" | "closed";
  transfers: Array<{ _id: string; from: string; to: string; amount: number; paid: boolean; byHand: boolean; byAdmin: boolean; slip: { imageUrl: string; verified: boolean } | null }>;
};

/** One row of the list of trips. */
export type TripRow = {
  _id: string;
  name: string;
  status: "open" | "summed" | "closed";
  people: number;
  bills: number;
  createdAt: string;
  /** Running figure while the trip is open: more than 0 gets money back. */
  net: number;
  /** The reader's own Transfers, once it is summed up. */
  transfers: Array<{ _id: string; amount: number; status: "unpaid" | "paid"; sends: boolean; otherId: string; otherName: string }>;
};

export type TripView = {
  _id: string;
  name: string;
  status: "open" | "summed" | "closed";
  makerId: string;
  meId: string;
  people: TripPerson[];
  bills: TripBill[];
  money: TripMoney[];
  /** Open trip: what they would be now. Afterwards: what they are. */
  transfers: TripTransferView[];
  /** How many there would be if each bill were paid by itself. */
  withoutTrip: number;
  summedAt: string | null;
  /** The maker can still open the trip again. */
  canReopen: boolean;
};

export const TRIP_STATUS_TEXT: Record<TripRow["status"], string> = { open: "ยังเพิ่มบิลได้", summed: "สรุปแล้ว", closed: "โอนครบแล้ว" };

/** What a person, their own Share aside, sends or gets: the words of every trip screen. */
export function netText(net: number): string {
  return net > 0 ? "จะได้คืน" : net < 0 ? "ต้องโอน" : "ไม่มียอดค้าง";
}

export const nameOf = (trip: Pick<TripView, "people">, userId: string) => trip.people.find((p) => p.userId === userId)?.name ?? "";
export const totalOf = (trip: Pick<TripView, "bills">) => fromSatang(addSatang(...trip.bills.map((b) => toSatang(b.total))));

export type NetRow = { billId: string; title: string; own: boolean; amount: number };

/**
 * Where a person's Net comes from, bill by bill: what they owe on other people's
 * bills, and what the others owe on theirs. Signed so that the rows sum to the
 * Net without its sign, whichever way the money goes.
 */
export function netRows(trip: Pick<TripView, "bills" | "money">, userId: string): NetRow[] {
  const getsBack = (trip.money.find((m) => m.userId === userId)?.net ?? 0) > 0;
  return trip.bills.flatMap((bill) => {
    const own = bill.ownerId === userId;
    const mine = addSatang(...bill.shares.filter((s) => s.userId === userId).map((s) => toSatang(s.amount)));
    const satang = own ? subtractSatang(addSatang(...bill.shares.map((s) => toSatang(s.amount))), mine) : mine;
    if (satang === 0) return [];
    return [{ billId: bill._id, title: bill.title, own, amount: own === getsBack ? fromSatang(satang) : -fromSatang(satang) }];
  });
}

/**
 * The Owners of bills the person owes a Share on, yet sends nothing to: what
 * has to be explained when debts are netted.
 */
export function nettedOwners(trip: Pick<TripView, "bills" | "transfers">, userId: string): string[] {
  const sendsTo = new Set(trip.transfers.filter((t) => t.from === userId).map((t) => t.to));
  const owners = trip.bills.filter((b) => b.ownerId !== userId && b.shares.some((s) => s.userId === userId && s.amount > 0)).map((b) => b.ownerId);
  return [...new Set(owners)].filter((id) => !sendsTo.has(id));
}
