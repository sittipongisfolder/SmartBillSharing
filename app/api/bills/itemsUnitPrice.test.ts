import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// #99: the create form sends each item as { items, qty, unit_price, price,
// line_total } (lib/createBill/payload.ts, pinned by capturedPost.test.ts).
// The session and the notifications are mocked; the routes, mongoose and the
// database are real.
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

const ownerId = new mongoose.Types.ObjectId();
const friendId = new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db!;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  await db().collection("users").insertMany([
    { _id: ownerId, name: "Owner", email: "owner@example.com", password: "x", role: "user" },
    { _id: friendId, name: "Friend", email: "friend@example.com", password: "x", role: "user" },
  ]);
  await db().collection("friendrelations").insertOne({ requesterId: ownerId, addresseeId: friendId, status: "accepted" });
});

function asOwner(method: string, url: string, body: object) {
  getServerSession.mockResolvedValueOnce({ user: { id: String(ownerId), name: "Owner", email: "owner@example.com", role: "user" } });
  return new NextRequest(url, { method, body: JSON.stringify(body) });
}

// Two rows as the form builds them: 2 x 80.00 and 3 x 30.00, 250.00 in all.
const formItems = [
  { items: "Fried rice", qty: 2, unit_price: 80, price: 160, line_total: 160, splitMode: "single", assignedParticipantKeys: [`user:${ownerId}`] },
  { items: "Tom yum", qty: 3, unit_price: 30, price: 90, line_total: 90, splitMode: "single", assignedParticipantKeys: [`user:${friendId}`] },
];

const createBody = {
  title: "Dinner",
  splitType: "personal",
  totalPrice: 250,
  items: formItems,
  participants: [
    { kind: "user", userId: String(ownerId), name: "Owner", amount: 160 },
    { kind: "user", userId: String(friendId), name: "Friend", amount: 90 },
  ],
};

describe("#99 a bill created from the form keeps each item's quantity and unit price", () => {
  it("POST /api/bills stores qty and unitPrice as sent, beside the line price", async () => {
    const res = await createBill(asOwner("POST", "http://localhost/api/bills", createBody));
    expect(res.status).toBe(201);

    const [bill] = await db().collection("bills").find().toArray();
    expect(bill.items.map((it: Record<string, unknown>) => ({ items: it.items, qty: it.qty, unitPrice: it.unitPrice, price: it.price }))).toEqual([
      { items: "Fried rice", qty: 2, unitPrice: 80, price: 160 },
      { items: "Tom yum", qty: 3, unitPrice: 30, price: 90 },
    ]);
  });

  it("bills stored in the old shapes still edit by title, their items untouched", async () => {
    // Row 1: what POST in app/api/bills/route.ts stored at 8cce332 (line 180
    // returned { items, price, splitMode, assignedParticipantIds }; Bill.create
    // then saved the schema defaults qty 1, unitPrice 0). Row 2: a row from
    // before afc25aa added qty and unitPrice to models/bill.ts (neither key).
    const billId = new mongoose.Types.ObjectId();
    await db().collection("bills").insertOne({
      _id: billId,
      title: "Old",
      items: [
        { items: "Pizza", qty: 1, unitPrice: 0, price: 80, splitMode: "equal", assignedParticipantIds: [] },
        { items: "Cola", price: 40, splitMode: "equal", assignedParticipantIds: [] },
      ],
      totalPrice: 120,
      splitType: "equal",
      participants: [
        { _id: new mongoose.Types.ObjectId(), kind: "user", userId: ownerId, name: "Owner", amount: 60, paymentStatus: "paid" },
        { _id: new mongoose.Types.ObjectId(), kind: "user", userId: friendId, name: "Friend", amount: 60, paymentStatus: "unpaid" },
      ],
      createdBy: ownerId,
      createdAt: new Date(),
      stage: "active",
      billStatus: "unpaid",
    });

    const res = await editBill(asOwner("PATCH", `http://localhost/api/bills/${billId}`, { title: "Renamed" }), {
      params: Promise.resolve({ billId: String(billId) }),
    });
    expect(res.status).toBe(200);

    const bill = await db().collection("bills").findOne({ _id: billId });
    expect(bill?.title).toBe("Renamed");
    expect(bill?.items.map((it: Record<string, unknown>) => ({ items: it.items, qty: it.qty, unitPrice: it.unitPrice, price: it.price }))).toEqual([
      { items: "Pizza", qty: 1, unitPrice: 0, price: 80 },
      // The edit saves the document, so mongoose writes the schema defaults into row 2.
      { items: "Cola", qty: 1, unitPrice: 0, price: 40 },
    ]);
  });
});
