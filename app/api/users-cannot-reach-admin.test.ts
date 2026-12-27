import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Spec #22, seam 3: a User cannot find, befriend or newly add an Admin. The
// session and the notices (LINE uses real keys) are mocked; the routes,
// mongoose and the database are real.
const { getServerSession, notifyFriendRequest } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  notifyFriendRequest: vi.fn(async () => undefined),
}));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillCreatedOwner: vi.fn(async () => undefined),
  notifyBillUpdated: vi.fn(async () => undefined),
  notifyBillClosed: vi.fn(async () => undefined),
  notifyFriendRequest,
}));

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { GET as searchUsers } from "@/app/api/users/route";
import { POST as friendRequest } from "@/app/api/friends/request/route";
import { POST as acceptRequest } from "@/app/api/friends/accept/route";
import { GET as listNotifications } from "@/app/api/notifications/route";
import { GET as listRequests } from "@/app/api/friends/requests/route";
import { POST as createBill } from "@/app/api/bills/route";
import { POST as createDraft } from "@/app/api/bills/draft/route";
import { PATCH as saveDraft } from "@/app/api/bills/[billId]/draft/route";
import { PATCH as publishBill } from "@/app/api/bills/[billId]/publish/route";
import { PATCH as editBill } from "@/app/api/bills/[billId]/route";

// The existing messages, as they were before this ticket (0ef5c46).
const CANNOT_BE_ADDED =
  "เพิ่มเข้าบิลได้เฉพาะเพื่อน หรือคนที่เคยอยู่ในบิลของคุณ ส่งคำขอเป็นเพื่อนก่อนแล้วลองใหม่";

const ownerId = new mongoose.Types.ObjectId();
const friendId = new mongoose.Types.ObjectId();
const adminId = new mongoose.Types.ObjectId(); // a friend of the owner, too (older data)
const noRoleId = new mongoose.Types.ObjectId(); // no role field at all
const billId = new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db!;
const params = { params: Promise.resolve({ billId: String(billId) }) };

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  notifyFriendRequest.mockClear();
  await db().collection("users").insertMany([
    { _id: ownerId, name: "Owner", email: "owner@example.com", password: "x", role: "user" },
    { _id: friendId, name: "Friend", email: "friend@example.com", password: "x", role: "user" },
    { _id: adminId, name: "Zed Admin", email: "zed@example.com", password: "x", role: "admin" },
    { _id: noRoleId, name: "Norole Person", email: "norole@example.com", password: "x" },
  ]);
  // The owner is friends with the Admin and the no-role account: only the role may stop the Admin.
  await db().collection("friendrelations").insertMany([
    { pairKey: `${ownerId}_${friendId}`, requesterId: ownerId, addresseeId: friendId, status: "accepted" },
    { pairKey: `${ownerId}_${adminId}`, requesterId: ownerId, addresseeId: adminId, status: "accepted" },
    { pairKey: `${ownerId}_${noRoleId}`, requesterId: ownerId, addresseeId: noRoleId, status: "accepted" },
  ]);
});

function asOwner() {
  getServerSession.mockResolvedValueOnce({
    user: { id: String(ownerId), name: "Owner", email: "owner@example.com", role: "user" },
  });
}
function req(method: string, url: string, body?: object) {
  asOwner();
  return new NextRequest(url, { method, body: body ? JSON.stringify(body) : undefined });
}
async function parts(res: Response) {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const bills = () => db().collection("bills").find().toArray();
const relations = () => db().collection("friendrelations").countDocuments();

const row = (id: mongoose.Types.ObjectId, name: string, amount: number) => ({
  kind: "user",
  userId: String(id),
  name,
  amount,
});
const ownerAndFriend = [row(ownerId, "Owner", 60), row(friendId, "Friend", 60)];
const withAdmin = [row(ownerId, "Owner", 60), row(adminId, "Zed Admin", 60)];
const TOTAL = 120;
const content = { title: "Dinner", splitType: "percentage", items: [{ items: "Pizza", price: TOTAL }], totalPrice: TOTAL };

describe("friend search and contacts", () => {
  it("typed search never returns an Admin, and still finds a User and an account with no role", async () => {
    const found = async (q: string) =>
      ((await (await searchUsers(req("GET", `http://localhost/api/users?q=${q}`))).json()) as { users: Array<{ name: string }> })
        .users.map((u) => u.name);

    expect(await found("Zed")).toEqual([]);
    expect(await found("zed@")).toEqual([]);
    expect(await found("Friend")).toEqual(["Friend"]);
    expect(await found("Norole")).toEqual(["Norole Person"]);
  });

  it("the contacts list never contains an Admin, even a friend or a co-participant, and keeps the rest", async () => {
    // The Admin is also on a bill the owner made (older data).
    await db().collection("bills").insertOne({
      title: "Old", items: [], totalPrice: 120, splitType: "percentage", createdBy: ownerId, stage: "active",
      billStatus: "unpaid",
      participants: [
        { kind: "user", userId: ownerId, name: "Owner", amount: 60, paymentStatus: "paid" },
        { kind: "user", userId: adminId, name: "Zed Admin", amount: 60, paymentStatus: "unpaid" },
      ],
    });

    const res = await searchUsers(req("GET", "http://localhost/api/users?scope=contacts"));
    const { users } = (await res.json()) as { users: Array<{ name: string }> };
    expect(users.map((u) => u.name).sort()).toEqual(["Friend", "Norole Person", "Owner"]);
  });
});

describe("a friend request", () => {
  const send = (target: string) => friendRequest(req("POST", "http://localhost/api/friends/request", { targetUserId: target }));

  it("to an Admin answers exactly as to an unknown id, and creates no relation and no notice", async () => {
    // No relation with the Admin at all, so only the role can make this differ.
    await db().collection("friendrelations").deleteMany({ addresseeId: adminId });
    const before = await relations();

    const toUnknown = await parts(await send(String(new mongoose.Types.ObjectId())));
    const toAdmin = await parts(await send(String(adminId)));

    expect(toAdmin).toEqual(toUnknown);
    expect(toAdmin.status).toBe(404);
    expect(await relations()).toBe(before);
    expect(notifyFriendRequest).not.toHaveBeenCalled();
  });

  it("to an Admin that already shares an accepted relation with the sender answers as unknown, too", async () => {
    const toUnknown = await parts(await send(String(new mongoose.Types.ObjectId())));
    expect(await parts(await send(String(adminId)))).toEqual(toUnknown);
  });

  it("to an account with no role field is sent (it is a User)", async () => {
    await db().collection("friendrelations").deleteMany({ addresseeId: noRoleId });
    const res = await send(String(noRoleId));
    expect(res.status).toBe(200);
    expect(await relations()).toBe(3);
    expect(notifyFriendRequest).toHaveBeenCalledTimes(1);
  });
});

describe("a pending friend request from an Admin (stored before the promotion)", () => {
  const accept = (from: string) => acceptRequest(req("POST", "http://localhost/api/friends/accept", { fromUserId: from }));
  const pending = async (from: mongoose.Types.ObjectId) => {
    await db().collection("friendrelations").deleteMany({ $or: [{ requesterId: from }, { addresseeId: from }] });
    await db().collection("friendrelations").insertOne({ pairKey: [String(from), String(ownerId)].sort().join(":"), requesterId: from, addresseeId: ownerId, status: "pending" });
    await db().collection("notifications").insertOne({ userId: ownerId, type: "FRIEND_REQUEST", fromUserId: from, title: "คำขอเป็นเพื่อน", message: "m", friendRequestStatus: "pending" });
  };
  const snapshot = async () => ({
    relations: await db().collection("friendrelations").find().sort({ _id: 1 }).toArray(),
    notices: await db().collection("notifications").find().sort({ _id: 1 }).toArray(),
  });

  it("accept answers as for a request that does not exist, changes no relation and no notice", async () => {
    await pending(adminId);
    const before = await snapshot();
    const unknown = await parts(await accept(String(new mongoose.Types.ObjectId())));
    const fromAdmin = await parts(await accept(String(adminId)));
    expect(unknown.status).toBe(400);
    expect(fromAdmin).toEqual(unknown);
    expect(await snapshot()).toEqual(before);
    expect((await db().collection("friendrelations").findOne({ requesterId: adminId }))?.status).toBe("pending");
  });

  it("the requests list leaves it out, in both directions, and keeps a request from a User", async () => {
    await pending(adminId);
    await pending(noRoleId);
    await db().collection("friendrelations").insertOne({ pairKey: `${ownerId}_${adminId}_out`, requesterId: ownerId, addresseeId: adminId, status: "pending" });
    asOwner();
    const body = (await (await listRequests()).json()) as { incoming: Array<{ _id: string }>; outgoing: Array<{ _id: string }> };
    expect(body.incoming.map((u) => String(u._id))).toEqual([String(noRoleId)]);
    expect(body.outgoing).toEqual([]);
  });

  it("the bell leaves out an older notice from an Admin, in the list and the unread count, and keeps those from a User or no-role account", async () => {
    await pending(adminId);
    await pending(noRoleId);
    await pending(friendId);
    await db().collection("notifications").updateMany({}, { $set: { isRead: false } }); // as the schema default stores it
    asOwner();
    const res = await listNotifications(new Request("http://localhost/api/notifications?filter=all"));
    const body = (await res.json()) as { items: Array<{ fromUserId: string }>; unreadCount: number };
    expect(body.items.map((n) => n.fromUserId).sort()).toEqual([String(noRoleId), String(friendId)].sort());
    expect(body.unreadCount).toBe(2);
    expect(await db().collection("notifications").countDocuments({ fromUserId: adminId })).toBe(1); // nothing deleted
  });

  it("the bell's own call (unread, limit 20) also leaves out the Admin's friend request, and keeps a bill notice from an Admin owner", async () => {
    await pending(adminId);
    await pending(friendId);
    // A bill notice from an Admin who owns an older bill stays shown, as the bill itself does (brief Q11).
    await db().collection("notifications").insertOne({ userId: ownerId, type: "BILL_ADDED_YOU", fromUserId: adminId, title: "บิลใหม่", message: "m" });
    await db().collection("notifications").updateMany({}, { $set: { isRead: false } });
    asOwner();
    const res = await listNotifications(new Request("http://localhost/api/notifications?filter=unread&limit=20"));
    const body = (await res.json()) as { items: Array<{ type: string; fromUserId: string }>; unreadCount: number };
    expect(body.items.map((n) => `${n.type} ${n.fromUserId}`).sort()).toEqual(
      [`BILL_ADDED_YOU ${adminId}`, `FRIEND_REQUEST ${friendId}`].sort(),
    );
    expect(body.unreadCount).toBe(2);
  });

  it("a request from an account with no role is still accepted", async () => {
    await pending(noRoleId);
    const res = await accept(String(noRoleId));
    expect(res.status).toBe(200);
    expect((await db().collection("friendrelations").findOne({ requesterId: noRoleId }))?.status).toBe("accepted");
  });
});

/** The five bill writes. Each sends a body that WOULD store the Admin if it got through. */
async function storeBill(stage: "draft" | "active", rows: Array<Record<string, unknown>>) {
  await db().collection("bills").insertOne({
    _id: billId, title: "Dinner", items: [{ items: "Pizza", price: TOTAL }], totalPrice: TOTAL, splitType: "percentage",
    participants: rows, createdBy: ownerId, createdAt: new Date(), stage, billStatus: "unpaid",
  });
}
const ownerRow = { kind: "user", userId: ownerId, name: "Owner", amount: 60, paymentStatus: "paid" };
const friendRow = { kind: "user", userId: friendId, name: "Friend", amount: 60, paymentStatus: "unpaid" };

const writes = [
  {
    name: "create (POST /api/bills)",
    setUp: async () => undefined,
    send: (p: object[]) => createBill(req("POST", "http://localhost/api/bills", { ...content, participants: p })),
  },
  {
    name: "new draft (POST /api/bills/draft)",
    setUp: async () => undefined,
    send: (p: object[]) => createDraft(req("POST", "http://localhost/api/bills/draft", { ...content, participants: p })),
  },
  {
    name: "draft save (PATCH /api/bills/[billId]/draft)",
    setUp: () => storeBill("draft", [ownerRow, friendRow]),
    send: (p: object[]) => saveDraft(req("PATCH", `http://localhost/api/bills/${billId}/draft`, { ...content, participants: p }), params),
  },
  {
    name: "publish (PATCH /api/bills/[billId]/publish)",
    setUp: () => storeBill("draft", [ownerRow, friendRow]),
    send: (p: object[]) => publishBill(req("PATCH", `http://localhost/api/bills/${billId}/publish`, { ...content, participants: p }), params),
  },
  {
    name: "edit (PATCH /api/bills/[billId])",
    setUp: () => storeBill("active", [ownerRow, friendRow]),
    send: (p: object[]) => editBill(req("PATCH", `http://localhost/api/bills/${billId}`, { participants: p }), params),
  },
];

describe("newly adding an Admin to a bill", () => {
  it.each(writes)("is refused with 400 and the existing message on $name, and nothing is stored", async ({ setUp, send }) => {
    await setUp();
    const before = await bills();
    // The owner and the friend stay; the Admin is the new third person.
    const body = [...ownerAndFriend.map((r) => ({ ...r, amount: 40 })), row(adminId, "Zed Admin", 40)];

    const { status, body: res } = await parts(await send(body));

    expect({ status, error: res.error }).toEqual({ status: 400, error: CANNOT_BE_ADDED });
    expect(await bills()).toEqual(before);
  });

  it.each(writes)("is the only thing wrong: an account with no role is added on $name", async ({ setUp, send }) => {
    await setUp();
    const body = [...ownerAndFriend.map((r) => ({ ...r, amount: 40 })), row(noRoleId, "Norole Person", 40)];

    const res = await send(body);

    expect(res.ok).toBe(true);
    const [bill] = await bills();
    expect(bill.participants.map((p: { userId: unknown }) => String(p.userId))).toContain(String(noRoleId));
  });
});

describe("a draft and a bill that already list an Admin (older data)", () => {
  // The Admin row is stored the way the first version wrote it: no `kind`, no guest fields.
  const oldAdminRow = { userId: adminId, name: "Zed Admin", amount: 60, paymentStatus: "unpaid" };
  const adminAmount = (bill: object) =>
    (bill as { participants: Array<{ userId: unknown; amount: number }> }).participants.filter((p) => String(p.userId) === String(adminId)).map((p) => p.amount);

  it("still saves as a draft, the Admin stays and the amounts are unchanged", async () => {
    await storeBill("draft", [ownerRow, oldAdminRow]);
    const res = await saveDraft(req("PATCH", `http://localhost/api/bills/${billId}/draft`, { ...content, title: "Renamed", participants: withAdmin }), params);
    expect(res.status).toBe(200);
    const [bill] = await bills();
    expect(bill.title).toBe("Renamed");
    expect(adminAmount(bill)).toEqual([60]);
    expect(bill.participants.map((p: { amount: number }) => p.amount)).toEqual([60, 60]);
  });

  it("still publishes, the Admin stays and the amounts are unchanged", async () => {
    await storeBill("draft", [ownerRow, oldAdminRow]);
    const res = await publishBill(req("PATCH", `http://localhost/api/bills/${billId}/publish`, { ...content, participants: withAdmin }), params);
    expect(res.status).toBe(200);
    const [bill] = await bills();
    expect(bill.stage).toBe("active");
    expect(adminAmount(bill)).toEqual([60]);
    expect(bill.participants.map((p: { amount: number }) => p.amount)).toEqual([60, 60]);
  });

  it("still edits, the Admin stays with the amount the owner set", async () => {
    await storeBill("active", [ownerRow, oldAdminRow]);
    const res = await editBill(
      req("PATCH", `http://localhost/api/bills/${billId}`, { participants: [row(ownerId, "Owner", 50), row(adminId, "Zed Admin", 70)] }),
      params,
    );
    expect(res.status).toBe(200);
    const [bill] = await bills();
    expect(adminAmount(bill)).toEqual([70]);
  });
});
