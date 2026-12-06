import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// Seam 4 of spec #22 (ticket #26): the real notice and LINE senders against an
// in-memory MongoDB. Only the network is stubbed: the LINE HTTP call is the
// global fetch, so a sender that reaches a recipient is seen as a push to that
// recipient's LINE user id. Expected values come from the ticket: an Admin
// gets no in-app notice and no LINE call; a User, and an account with no role
// field, get both as before; an Admin's stored LINE link and settings stay.

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import {
  notifyBillAddedYou,
  notifyBillClosed,
  notifyBillCreatedOwner,
  notifyBillStatusChanged,
  notifyBillUpdated,
  notifyFriendRequest,
  notifyGuestPaidToOwner,
} from "@/lib/notify";
import { pushToUserLine, pushToUserLineWithImage } from "@/lib/lineNotify";
import { GET as cronGET } from "@/app/api/cron/daily-unpaid-summary/route";

const id = () => new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db!;

const owner = id(); // a User
const admin = id(); // an Admin who still holds a LINE link and settings
const noRole = id(); // an account with no role field at all
const other = id(); // a User
const bill = id();
const guestId = id();

const LINE_ID: Record<string, string> = {
  [String(owner)]: "U-owner",
  [String(admin)]: "U-admin",
  [String(noRole)]: "U-norole",
  [String(other)]: "U-other",
};
const lineIdsPushed = new Set<string>();

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

async function seed(billStatus = "unpaid", createdBy = owner) {
  await clearTestMongo();
  lineIdsPushed.clear();
  vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "test-token");
  vi.stubEnv("CRON_SECRET", "test-cron-secret");
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (!String(url).startsWith("https://api.line.me/")) throw new Error(`unexpected network call to ${url}`);
    lineIdsPushed.add(JSON.parse(init.body).to);
    return { ok: true, text: async () => "" };
  });
  const account = (_id: mongoose.Types.ObjectId, name: string, role?: string) => ({
    _id,
    name,
    email: `${name}@example.com`,
    password: "x",
    ...(role ? { role } : {}),
    line: { userId: LINE_ID[String(_id)], linkedAt: new Date("2026-01-01") },
    lineNotifyEnabled: true,
  });
  await db().collection("users").insertMany([
    account(owner, "owner", "user"),
    account(admin, "admin", "admin"),
    account(noRole, "norole"),
    account(other, "other", "user"),
  ]);
  const row = (userId: mongoose.Types.ObjectId, name: string, paymentStatus = "unpaid") => ({
    _id: id(), kind: "user", userId, name, amount: 30, paymentStatus,
  });
  await db().collection("bills").insertOne({
    _id: bill,
    title: "Dinner",
    items: [{ items: "Pizza", price: 120 }],
    totalPrice: 120,
    splitType: "percentage",
    participants: [
      row(owner, "owner", "paid"),
      row(admin, "admin", billStatus === "paid" ? "paid" : "unpaid"),
      row(noRole, "norole", billStatus === "paid" ? "paid" : "unpaid"),
      row(other, "other", billStatus === "paid" ? "paid" : "unpaid"),
      { _id: guestId, kind: "guest_placeholder", name: "Guest", amount: 30, paymentStatus: "unpaid" },
    ],
    createdBy,
    createdAt: new Date(),
    stage: "active",
    billStatus,
  });
}

const noticeOwners = async () =>
  (await db().collection("notifications").find().toArray()).map((n) => String(n.userId));

describe("an Admin gets no bill or friend notice, by app or LINE", () => {
  const events: Array<[string, () => Promise<unknown>, string[]]> = [
    // [name, send, the non-Admin recipients who must still be told]
    ["added to a bill", () => notifyBillAddedYou({ billId: bill, actorUserId: owner }), [noRole, other].map(String)],
    ["bill edited", () => notifyBillUpdated({ billId: bill, actorUserId: owner }), [owner, noRole, other].map(String)],
    ["share marked paid (to the Admin)", () => notifyBillStatusChanged({ billId: bill, targetUserId: admin, actorUserId: owner, action: "paid" }), []],
    ["share marked paid (to a User)", () => notifyBillStatusChanged({ billId: bill, targetUserId: other, actorUserId: owner, action: "paid" }), [String(other)]],
    ["friend request to an Admin", () => notifyFriendRequest({ targetUserId: admin, fromUserId: owner }), []],
    ["friend request to a User with no role", () => notifyFriendRequest({ targetUserId: noRole, fromUserId: owner }), [String(noRole)]],
  ];

  it.each(events)("%s", async (_name, send, tellUsers) => {
    await seed();
    await send();
    const told = (await noticeOwners()).sort();
    expect(told).toEqual([...tellUsers].sort());
    expect([...lineIdsPushed].sort()).toEqual(tellUsers.map((u) => LINE_ID[u]).sort());
  });

  it("a closed bill tells the Users on it and not the Admin", async () => {
    await seed("paid");
    await notifyBillClosed({ billId: bill });
    const told = (await noticeOwners()).sort();
    expect(told).toEqual([owner, noRole, other].map(String).sort());
    expect(lineIdsPushed.has("U-admin")).toBe(false);
    expect(lineIdsPushed.has("U-norole")).toBe(true);
  });

  it("an Admin who owns an old bill is not told it was created or that a guest paid", async () => {
    await seed("unpaid", admin);
    await notifyBillCreatedOwner({ billId: bill });
    await notifyGuestPaidToOwner({ billId: bill, guestName: "Guest", guestId, action: "slip_uploaded" });
    expect(await noticeOwners()).toEqual([]);
    expect(lineIdsPushed.size).toBe(0);
  });

  it("an owner who is a User is told the bill was created", async () => {
    await seed();
    await notifyBillCreatedOwner({ billId: bill });
    expect(await noticeOwners()).toEqual([String(owner)]);
    expect([...lineIdsPushed]).toEqual(["U-owner"]);
  });

  it("the LINE senders refuse an Admin on their own, text and image alike", async () => {
    await seed();
    const picture = "https://res.cloudinary.com/x/image/upload/a.jpg";
    const text = await pushToUserLine(String(admin), "hello");
    const image = await pushToUserLineWithImage(String(admin), "hello", picture);
    expect(lineIdsPushed.size).toBe(0);
    expect(text).toEqual({ ok: false, reason: "not_recipient" });
    expect(image).toEqual({ ok: false, reason: "not_recipient" });
    // and the same call for a User still goes out
    expect((await pushToUserLine(String(other), "hello")).ok).toBe(true);
    expect((await pushToUserLineWithImage(String(noRole), "hello", picture)).ok).toBe(true);
    expect([...lineIdsPushed].sort()).toEqual(["U-norole", "U-other"]);
  });

  it("changes no LINE link, no setting and no setting row of the Admin", async () => {
    await seed();
    const settings = { userId: admin, enabledTypes: ["BILL_UPDATED"], dailySummaryEnabled: true, dailySummaryHour: 9 };
    await db().collection("notificationsettings").insertOne(settings);
    const before = {
      user: await db().collection("users").findOne({ _id: admin }),
      settings: await db().collection("notificationsettings").find({ userId: admin }).toArray(),
    };
    await notifyBillAddedYou({ billId: bill, actorUserId: owner });
    await notifyBillUpdated({ billId: bill, actorUserId: owner });
    await notifyFriendRequest({ targetUserId: admin, fromUserId: owner });
    await pushToUserLine(String(admin), "hello");
    expect(await db().collection("users").findOne({ _id: admin })).toEqual(before.user);
    expect(await db().collection("notificationsettings").find({ userId: admin }).toArray()).toEqual(before.settings);
  });

  it("writes no settings row for an Admin who had none", async () => {
    await seed();
    await notifyBillAddedYou({ billId: bill, actorUserId: owner });
    expect(await db().collection("notificationsettings").countDocuments({ userId: admin })).toBe(0);
  });
});

describe("the daily unpaid summary", () => {
  const call = () =>
    cronGET(new Request("http://localhost/api/cron/daily-unpaid-summary", { headers: { authorization: "Bearer test-cron-secret" } }));

  it("skips an Admin on an unpaid bill and still sends to the Users on it", async () => {
    await seed();
    await db().collection("notificationsettings").insertMany(
      [admin, noRole, other].map((userId) => ({ userId, dailySummaryEnabled: true }))
    );
    const adminSettings = await db().collection("notificationsettings").findOne({ userId: admin });

    const res = await call();
    expect(res.status).toBe(200);

    const summaries = (await db().collection("notifications").find({ type: "DAILY_UNPAID_SUMMARY" }).toArray()).map((n) => String(n.userId));
    expect(summaries.sort()).toEqual([noRole, other].map(String).sort());
    expect([...lineIdsPushed].sort()).toEqual(["U-norole", "U-other"]);
    // the Admin's settings row is untouched (no lastDailySummaryAt written)
    expect(await db().collection("notificationsettings").findOne({ userId: admin })).toEqual(adminSettings);
  });

  it("is still closed without the secret", async () => {
    await seed();
    const res = await cronGET(new Request("http://localhost/api/cron/daily-unpaid-summary"));
    expect(res.status).toBe(403);
  });
});
