import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// The session and the notifications (LINE uses real keys) are mocked; the
// routes, mongoose and the database are real.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillCreatedOwner: vi.fn(async () => undefined),
  notifyBillUpdated: vi.fn(async () => undefined),
  notifyBillClosed: vi.fn(async () => undefined),
}));

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST as createBill } from "@/app/api/bills/route";
import { PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { PATCH as publishBill } from "@/app/api/bills/[billId]/publish/route";
import { PUT as adminEditBill } from "@/app/api/admin/bills/[billId]/route";

// The owner's routes and the admin's route word the rest of the message differently.
const SHARES_OFF = /^ยอดของแต่ละคนรวมกันไม่เท่ากับยอดรวมของบิล/;
// A total of 120 baht, so shares that add up to 100 (a percentage) are wrong too.
const TOTAL = 120;
const ADDS_UP: [number, number] = [72, 48];
const DO_NOT_ADD_UP: Array<[string, [number, number]]> = [
  ["a satang short", [72, 47.99]],
  ["a satang over", [72, 48.01]],
];

const ownerId = new mongoose.Types.ObjectId();
const friendId = new mongoose.Types.ObjectId();
const adminId = new mongoose.Types.ObjectId();
const billId = new mongoose.Types.ObjectId();
const ownerRowId = new mongoose.Types.ObjectId();
const friendRowId = new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db!;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  await db().collection("users").insertMany([
    { _id: ownerId, name: "Owner", email: "owner@example.com", password: "x", role: "user" },
    { _id: friendId, name: "Friend", email: "friend@example.com", password: "x", role: "user" },
    { _id: adminId, name: "Admin", email: "admin@example.com", password: "x", role: "admin" },
  ]);
  await db().collection("friendrelations").insertOne({ requesterId: ownerId, addresseeId: friendId, status: "accepted" });
});

/** The participant rows a page sends for the owner and the friend. */
const participantsWithShares = ([owner, friend]: [number, number]) => [
  { kind: "user", userId: String(ownerId), name: "Owner", amount: owner },
  { kind: "user", userId: String(friendId), name: "Friend", amount: friend },
];

/** A bill of 120 baht split by percentage between the owner and a friend, 60 each. */
async function storeBill(stage: "active" | "draft") {
  await db().collection("bills").insertOne({
    _id: billId,
    title: "Dinner",
    items: [{ items: "Pizza", price: TOTAL }],
    totalPrice: TOTAL,
    splitType: "percentage",
    participants: [
      { _id: ownerRowId, kind: "user", userId: ownerId, name: "Owner", amount: 60, paymentStatus: "paid" },
      { _id: friendRowId, kind: "user", userId: friendId, name: "Friend", amount: 60, paymentStatus: "unpaid" },
    ],
    createdBy: ownerId,
    createdAt: new Date(),
    stage,
    billStatus: "unpaid",
  });
}

const bills = () => db().collection("bills").find().toArray();

function request(method: string, url: string, body: object, as: "owner" | "admin" = "owner") {
  const user =
    as === "owner"
      ? { id: String(ownerId), name: "Owner", email: "owner@example.com", role: "user" }
      : { id: String(adminId), name: "Admin", email: "admin@example.com", role: "admin" };
  getServerSession.mockResolvedValueOnce({ user });
  return new NextRequest(url, { method, body: JSON.stringify(body) });
}

async function statusAndError(res: Response) {
  return { status: res.status, error: ((await res.json()) as { error?: string }).error };
}

const params = { params: Promise.resolve({ billId: String(billId) }) };

const writers: Array<{ name: string; setUp: () => Promise<void>; send: (shares: [number, number]) => Promise<Response> }> = [
  {
    name: "creating a bill (POST /api/bills)",
    setUp: async () => undefined,
    send: (shares) =>
      createBill(
        request("POST", "http://localhost/api/bills", {
          title: "Dinner",
          splitType: "percentage",
          items: [{ items: "Pizza", price: TOTAL }],
          totalPrice: TOTAL,
          participants: participantsWithShares(shares),
        }),
      ),
  },
  {
    name: "editing a bill (PATCH /api/bills/[billId])",
    setUp: () => storeBill("active"),
    send: (shares) =>
      editBill(request("PATCH", `http://localhost/api/bills/${billId}`, { participants: participantsWithShares(shares) }), params),
  },
  {
    name: "publishing a draft (PATCH /api/bills/[billId]/publish)",
    setUp: () => storeBill("draft"),
    send: (shares) =>
      publishBill(
        request("PATCH", `http://localhost/api/bills/${billId}/publish`, {
          title: "Dinner",
          splitType: "percentage",
          items: [{ items: "Pizza", price: TOTAL }],
          totalPrice: TOTAL,
          participants: participantsWithShares(shares),
        }),
        params,
      ),
  },
  {
    name: "an admin correcting a bill (PUT /api/admin/bills/[billId])",
    setUp: () => storeBill("active"),
    send: ([owner, friend]) =>
      adminEditBill(
        request(
          "PUT",
          `http://localhost/api/admin/bills/${billId}`,
          { participants: [{ _id: String(ownerRowId), amount: owner }, { _id: String(friendRowId), amount: friend }] },
          "admin",
        ),
        params,
      ),
  },
];

const refusals = writers.flatMap((w) => DO_NOT_ADD_UP.map(([off, shares]) => ({ ...w, off, shares })));

describe("a share total that does not add up", () => {
  it.each(refusals)("is refused when $name with shares $off, and nothing is stored", async ({ setUp, send, shares }) => {
    await setUp();
    const before = await bills();

    expect(await statusAndError(await send(shares))).toEqual({ status: 400, error: expect.stringMatching(SHARES_OFF) });
    expect(await bills()).toEqual(before);
  });

  it.each(writers)("is the only thing wrong: the same request with shares that add up passes when $name", async ({ setUp, send }) => {
    await setUp();

    // Create answers 201, the others 200.
    expect((await send(ADDS_UP)).ok).toBe(true);
    const [bill] = await bills();
    expect(bill.participants.map((p: { amount: number }) => p.amount)).toEqual(ADDS_UP);
  });
});

// #95: a Bill total typed above or below the items (a service charge, a discount).
describe("an admin sending the items of a bill whose total differs from them", () => {
  const item = (price: number) => ({ items: "Pizza", qty: 1, unitPrice: price, price, splitMode: "equal", assignedParticipantIds: [] });
  const send = async (stored: { total: number; shares: [number, number] }, body: Record<string, unknown>) => {
    await storeBill("active");
    const [owner, friend] = stored.shares;
    await db().collection("bills").updateOne({ _id: billId }, { $set: { totalPrice: stored.total, "participants.0.amount": owner, "participants.1.amount": friend } });
    const res = await adminEditBill(request("PUT", `http://localhost/api/admin/bills/${billId}`, body, "admin"), params);
    const bill = await db().collection("bills").findOne({ _id: billId });
    return { status: res.status, total: bill?.totalPrice, title: bill?.title };
  };
  const shares = (owner: number, friend: number) => [{ _id: String(ownerRowId), amount: owner }, { _id: String(friendRowId), amount: friend }];

  it.each([["above", 132], ["below", 100]])("the same items keep a total %s them", async (_where, total) => {
    expect(await send({ total, shares: [total / 2, total / 2] }, { title: "Renamed", items: [item(TOTAL)] })).toEqual({ status: 200, total, title: "Renamed" });
  });

  it("changed items move the total by what they changed", async () => {
    expect(await send({ total: 132, shares: [66, 66] }, { items: [item(TOTAL + 10)], participants: shares(71, 71) })).toMatchObject({ status: 200, total: 142 });
  });

  it("a total sent with the items is the one used", async () => {
    expect(await send({ total: 132, shares: [66, 66] }, { items: [item(TOTAL)], totalPrice: 120, participants: shares(60, 60) })).toMatchObject({ status: 200, total: 120 });
  });

  it("changed items whose shares were left behind are refused", async () => {
    expect(await send({ total: 132, shares: [66, 66] }, { items: [item(TOTAL + 10)] })).toMatchObject({ status: 400, total: 132 });
  });
});
