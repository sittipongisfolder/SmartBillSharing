// A bill for the tests of paying again after a share changes (#38, spec #13):
// Olive owns it and paid the shop, Ann and Bob are on it. Rows are written
// straight to the database, so a test can store a row in any shape the app
// ever wrote. Amounts come from the spec's own example (100, 150, 70).

import mongoose from "mongoose";
import { NextRequest } from "next/server";
import { hashToken } from "@/lib/tokens";

const id = () => new mongoose.Types.ObjectId();
export const olive = id();
export const ann = id();
export const bob = id();
export const cara = id(); // a friend of Olive who is not on the bill
export const boss = id(); // an Admin
export const guest = id();
export const billId = id();
export const rowIds = { olive: id(), ann: id(), bob: id(), guest: id() };
export const GUEST_TOKEN = "guest-token-for-the-test";
export const LONG_AGO = new Date("2026-11-01T05:00:00Z");

export const db = () => mongoose.connection.db!;

export type Row = Record<string, unknown> & { name?: string; amount: number; paymentStatus?: string; paidAmount?: number };

/** A slip as the app stores one that passed. */
export const slipOf = (reference: string, verified = true) => ({
  imageUrl: `https://res.cloudinary.com/demo/${reference}.jpg`,
  publicId: reference,
  provider: "slipok",
  reference,
  checkedAt: LONG_AGO,
  verified,
});

export const row = {
  olive: (over: Partial<Row> = {}): Row => ({ _id: rowIds.olive, kind: "user", userId: olive, name: "Olive", amount: 100, paymentStatus: "paid", paidAt: LONG_AGO, ...over }),
  ann: (over: Partial<Row> = {}): Row => ({ _id: rowIds.ann, kind: "user", userId: ann, name: "Ann", amount: 100, paymentStatus: "unpaid", ...over }),
  bob: (over: Partial<Row> = {}): Row => ({ _id: rowIds.bob, kind: "user", userId: bob, name: "Bob", amount: 100, paymentStatus: "unpaid", ...over }),
  guest: (over: Partial<Row> = {}): Row => ({ _id: rowIds.guest, kind: "guest", guestId: guest, name: "Gus", amount: 100, paymentStatus: "unpaid", ...over }),
};

/** A paid row: `paidAmount` is left out for a row written before this change. */
export const paid = (over: Partial<Row> = {}): Partial<Row> => ({ paymentStatus: "paid", paidAt: LONG_AGO, ...over });

export async function seedPeople() {
  const account = (_id: mongoose.Types.ObjectId, name: string, role = "user") => ({
    _id, name, email: `${name.toLowerCase()}@example.com`, password: "x", role, ...(name === "Olive" ? { promptPayPhone: "0812345678" } : {}),
  });
  await db().collection("users").insertMany([
    account(olive, "Olive"), account(ann, "Ann"), account(bob, "Bob"), account(cara, "Cara"), account(boss, "Boss", "admin"),
  ]);
  await db().collection("friendrelations").insertMany(
    [ann, bob, cara].map((addresseeId) => ({ requesterId: olive, addresseeId, status: "accepted", pairKey: `${olive}:${addresseeId}` })),
  );
  await db().collection("guests").insertOne({ _id: guest, displayName: "Gus" });
  await db().collection("guestaccesslinks").insertOne({
    guestId: guest, billId, tokenHash: hashToken(GUEST_TOKEN), isActive: true, createdAt: LONG_AGO,
  });
}

/** Stores the bill; its total is the sum of the shares unless `over` says otherwise. */
export async function storeBill(participants: Row[], over: Record<string, unknown> = {}) {
  const total = Math.round(participants.reduce((sum, p) => sum + p.amount, 0) * 100) / 100;
  const others = participants.filter((p) => String(p.userId) !== String(olive));
  const paidCount = others.filter((p) => p.paymentStatus === "paid" || p.paymentStatus === "pending").length;
  const bill = {
    _id: billId,
    title: "Dinner",
    items: [{ _id: id(), items: "Pizza", qty: 1, unitPrice: total, price: total, splitMode: "equal", assignedParticipantIds: [] }],
    totalPrice: total,
    splitType: "percentage",
    participants,
    description: "",
    createdBy: olive,
    createdAt: LONG_AGO,
    stage: "active",
    billStatus: paidCount === others.length ? "paid" : paidCount > 0 ? "pending" : "unpaid",
    __v: 0,
    ...over,
  };
  // A field set to undefined is a field the stored row does not have.
  await db().collection("bills").insertOne(bill, { ignoreUndefined: true });
}

/** The whole stored bill, for "nothing was written". */
export const storedBill = () => db().collection("bills").findOne({ _id: billId });

export async function storedRow(who: keyof typeof rowIds): Promise<Row> {
  const bill = await storedBill();
  return bill!.participants.find((p: { _id: unknown }) => String(p._id) === String(rowIds[who]));
}

/** What a stored row says about money, in one object. */
export async function money(who: keyof typeof rowIds) {
  const { amount, paymentStatus, paidAmount } = await storedRow(who);
  return { amount, paymentStatus, paidAmount };
}

export const sessionOf = (who: mongoose.Types.ObjectId) => ({
  user: { id: String(who), name: "Someone", email: "someone@example.com", role: who === boss ? "admin" : "user" },
});

export const params = { params: Promise.resolve({ billId: String(billId) }) };

export const jsonRequest = (method: string, body?: object) =>
  new NextRequest(`http://localhost/api/bills/${billId}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

export function slipRequest(form: Record<string, string> = {}) {
  const data = new FormData();
  data.append("file", new File([new Uint8Array([1, 2, 3])], "slip.jpg", { type: "image/jpeg" }));
  for (const [key, value] of Object.entries(form)) data.append(key, value);
  return new NextRequest(`http://localhost/api/bills/${billId}/slip-check`, { method: "POST", body: data });
}

/** The participant rows the owner's edit sheet sends: the people and their shares. */
export const shares = (amounts: { olive: number; ann?: number; bob?: number; cara?: number }) =>
  Object.entries(amounts).map(([name, amount]) => ({ userId: String({ olive, ann, bob, cara }[name]), name: name[0].toUpperCase() + name.slice(1), amount }));
