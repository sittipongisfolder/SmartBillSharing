import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Seam 3 of spec #11 (ticket #42): every reader of an account treats a deleted
// one as nobody. The deleted account is stored here as D6 describes it, plus
// what a request that ran at the same moment could still have left beside it (a
// friend relation, a settings row, a link code), so each reader is tested
// itself and not the clean-up. Cat is the control: alive, with the same rows.
const { getServerSession, sendMail } = vi.hoisted(() => ({ getServerSession: vi.fn(), sendMail: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/mailer", () => ({ isEmailConfigured: () => true, sendPasswordResetEmail: sendMail, sendRegistrationConfirmEmail: sendMail }));
vi.mock("@/lib/afterResponse", () => ({ afterResponse: (_name: string, work: () => Promise<unknown>) => void work() }));

import { authOptions } from "@/lib/authOptions";
import { addableUserIds } from "@/lib/billParticipants";
import { canReceiveNotices } from "@/lib/noticeRecipient";
import { pushToUserLine, pushToUserLineWithImage } from "@/lib/lineNotify";
import { notifyBillAddedYou, notifyBillClosed, notifyBillUpdated, notifyFriendRequest } from "@/lib/notify";
import { hashToken } from "@/lib/tokens";
import { buildPairKey } from "@/models/friendRelation";
import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { GET as adminUsers } from "@/app/api/admin/users/route";
import { GET as adminOverview } from "@/app/api/admin/overview/route";
import { GET as adminBill, PUT as adminEditBill } from "@/app/api/admin/bills/[billId]/route";
import { GET as adminBills } from "@/app/api/admin/bills/route";
import { POST as changePassword } from "@/app/api/account/change-password/route";
import { POST as forgotPassword } from "@/app/api/auth/forgot-password/route";
import { POST as resetPassword } from "@/app/api/auth/reset-password/route";
import { GET as listBills, POST as createBill } from "@/app/api/bills/route";
import { GET as openBill, PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { PATCH as setPayment } from "@/app/api/bills/[billId]/participants/route";
import { PATCH as saveDraft } from "@/app/api/bills/[billId]/draft/route";
import { PATCH as publishDraft } from "@/app/api/bills/[billId]/publish/route";
import { POST as createDraft } from "@/app/api/bills/draft/route";
import { GET as dailySummary } from "@/app/api/cron/daily-unpaid-summary/route";
import { POST as acceptFriend } from "@/app/api/friends/accept/route";
import { GET as friendList } from "@/app/api/friends/list/route";
import { POST as requestFriend } from "@/app/api/friends/request/route";
import { GET as friendRequests } from "@/app/api/friends/requests/route";
import { POST as lineWebhook } from "@/app/api/line/webhook/route";
import { GET as notices } from "@/app/api/notifications/route";
import { POST as register } from "@/app/api/register/route";
import { GET as searchUsers } from "@/app/api/users/route";

const DELETED_NAME = "ผู้ใช้ที่ถูกลบ";
const PASSWORD = "correct horse 1";
type Row = Record<string, unknown>;

const oid = (n: number) => new mongoose.Types.ObjectId(n.toString(16).padStart(24, "d"));
const me = oid(1);
const gone = oid(2);
const cat = oid(3);
const admin = oid(4);
const GONE = String(gone);
const CAT = String(cat);
const GONE_EMAIL = `deleted-${GONE}@deleted.invalid`;
const table = (name: string) => mongoose.connection.db!.collection(name);
const pushed = new Set<string>();

const session = (id: mongoose.Types.ObjectId, role = "user") =>
  getServerSession.mockResolvedValue({ user: { id: String(id), email: id === me ? "me@example.com" : "admin@example.com", name: "Me", role } });
const request = (url = "http://localhost/api", body?: unknown, method = body === undefined ? "GET" : "POST") =>
  new NextRequest(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (billId: mongoose.Types.ObjectId) => ({ params: Promise.resolve({ billId: String(billId) }) });
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, never> & Row });

const row = (userId: mongoose.Types.ObjectId, name: string, amount: number, paymentStatus = "paid"): Row => ({
  _id: oid(0x100 + Number(`0x${String(userId).slice(-2)}`)), kind: "user", userId, name, amount, paymentStatus,
});
const people = (status = "paid") => [row(me, "Me", 30), row(gone, DELETED_NAME, 30, status), row(cat, "Cat", 30, status)];
const insertBill = async (_id: mongoose.Types.ObjectId, more: Row = {}) => {
  await table("bills").insertOne({
    _id, title: "Trip", items: [{ items: "Rice", price: 90 }], totalPrice: 90, splitType: "equal", participants: people(),
    createdBy: me, createdAt: new Date(), stage: "active", billStatus: "paid", __v: 0, ...more,
  });
  return _id;
};
const namesOn = async (billId: mongoose.Types.ObjectId) =>
  ((await table("bills").findOne({ _id: billId }))!.participants as Row[]).map((p) => p.name);

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  await clearTestMongo();
  pushed.clear();
  getServerSession.mockReset();
  sendMail.mockReset().mockResolvedValue({ delivered: true });
  vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "test-token");
  vi.stubEnv("LINE_CHANNEL_SECRET", "test-secret");
  vi.stubEnv("LINE_LINK_CODE_SALT", "test-salt");
  vi.stubEnv("CRON_SECRET", "test-cron");
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (!String(url).startsWith("https://api.line.me/")) throw new Error(`unexpected network call to ${url}`);
    const { to } = JSON.parse(init.body);
    if (to) pushed.add(to);
    return { ok: true, text: async () => "" };
  });
  const password = await bcrypt.hash(PASSWORD, 4);
  const now = new Date();
  await User.collection.insertMany([
    { _id: me, name: "Me", email: "me@example.com", password, role: "user", createdAt: now },
    {
      _id: gone, name: DELETED_NAME, email: GONE_EMAIL, password: "deleted:x", role: "user", bank: "", bankAccountNumber: "", lineNotifyEnabled: false,
      disabledAt: now, sessionsRevokedAt: now, deletedAt: now, createdAt: now,
    },
    { _id: cat, name: "Cat", email: "cat@example.com", password, role: "user", createdAt: now, line: { userId: "U-cat" }, lineNotifyEnabled: true },
    { _id: admin, name: "Admin", email: "admin@example.com", password, role: "admin", createdAt: new Date(0) },
  ]);
  const relation = (a: mongoose.Types.ObjectId, b: mongoose.Types.ObjectId, status: string) => ({
    pairKey: buildPairKey(String(a), String(b)), requesterId: a, addresseeId: b, status,
  });
  await table("friendrelations").insertMany([relation(me, gone, "accepted"), relation(me, cat, "accepted")]);
  session(me);
});
const setRelations = async (status: string, from: "me" | "them") =>
  table("friendrelations").updateMany({}, [
    { $set: { status, ...(from === "them" ? { requesterId: "$addresseeId", addresseeId: "$requesterId" } : {}) } },
  ]);

describe("a deleted account cannot be found or added", () => {
  it.each([DELETED_NAME, "ถูกลบ", "deleted-", GONE_EMAIL])("search for %j finds nobody", async (q) => {
    const { body } = await answer(await searchUsers(request(`http://localhost/api/users?q=${encodeURIComponent(q)}`)));
    expect(body.users).toEqual([]);
  });

  it("contacts leave it out, as a friend and as someone on an old bill", async () => {
    await insertBill(oid(0x51));
    const { body } = await answer(await searchUsers(request("http://localhost/api/users?scope=contacts")));
    expect((body.users as Row[]).map((u) => u._id)).toEqual([String(me), CAT]);
  });

  it("the check on who may be added to a bill refuses it", async () => {
    await insertBill(oid(0x51));
    expect([...(await addableUserIds(String(me), [GONE, CAT]))]).toEqual([CAT]);
  });

  it("a new bill or draft with it is refused, and nothing is stored", async () => {
    const body = (id: string) => ({
      title: "New", splitType: "equal", totalPrice: 90, items: [{ items: "Rice", qty: 1, unit_price: 90, price: 90 }],
      participants: [{ kind: "user", userId: String(me), name: "Me", amount: 0 }, { kind: "user", userId: id, name: "Ann", amount: 0 }],
    });
    for (const route of [createBill, createDraft]) {
      expect((await route(request(undefined, body(GONE)))).status).toBe(400);
      expect(await table("bills").countDocuments()).toBe(0);
      expect((await route(request(undefined, body(CAT)))).status).toBe(201);
      await table("bills").deleteMany({});
    }
  });

  it("adding it to a bill in the editor is refused", async () => {
    const billId = await insertBill(oid(0x51), { participants: [row(me, "Me", 45), row(cat, "Cat", 45, "unpaid")] });
    const participants = [{ userId: String(me), name: "Me" }, { userId: CAT, name: "Cat" }, { userId: GONE, name: "Ann" }];
    expect((await editBill(request(undefined, { splitType: "equal", participants }, "PATCH"), at(billId))).status).toBe(400);
    expect(await namesOn(billId)).toEqual(["Me", "Cat"]);
  });
});

describe("a deleted account cannot be a friend", () => {
  it("the friends list leaves it out", async () => {
    const { body } = await answer(await friendList());
    expect((body.friends as Row[]).map((f) => f._id)).toEqual([CAT]);
  });

  it.each(["me", "them"] as const)("the requests list leaves it out (sent by %s)", async (from) => {
    await setRelations("pending", from);
    const { body } = await answer(await friendRequests());
    expect([body.incoming, body.outgoing].flat().map((u) => (u as Row)._id)).toEqual([CAT]);
  });

  it("a request to it is answered as for an unknown account, and nothing is stored", async () => {
    await table("friendrelations").deleteMany({});
    const unknown = await answer(await requestFriend(request(undefined, { targetUserId: String(oid(0xee)) })));
    expect(await answer(await requestFriend(request(undefined, { targetUserId: GONE })))).toEqual(unknown);
    expect(unknown.status).toBe(404);
    expect(await table("friendrelations").countDocuments()).toBe(0);
    expect((await requestFriend(request(undefined, { targetUserId: CAT }))).status).toBe(200);
  });

  it("a request from it cannot be accepted", async () => {
    await setRelations("pending", "them");
    expect((await acceptFriend(request(undefined, { fromUserId: GONE }))).status).toBe(400);
    expect(await table("friendrelations").countDocuments({ status: "accepted" })).toBe(0);
    expect((await acceptFriend(request(undefined, { fromUserId: CAT }))).status).toBe(200);
  });

  it("the bell leaves out a friend request whose sender is gone, and its count", async () => {
    const notice = (from?: mongoose.Types.ObjectId) => ({
      userId: me, type: "FRIEND_REQUEST", title: "x", message: "x", friendRequestStatus: "pending", isRead: false, createdAt: new Date(), ...(from ? { fromUserId: from } : {}),
    });
    await table("notifications").insertMany([
      notice(cat), notice(gone), notice(), { ...notice(), fromUserId: null }, { userId: me, type: "BILL_CLOSED", title: "x", message: "x", isRead: false, createdAt: new Date() },
    ]);
    const { body } = await answer(await notices(new Request("http://localhost/api/notifications?filter=unread")));
    expect((body.items as Row[]).map((n) => [n.type, n.fromUserId]).sort()).toEqual([["BILL_CLOSED", undefined], ["FRIEND_REQUEST", CAT]]);
    expect(body.unreadCount).toBe(2);
  });
});

describe("a deleted account gets no notice", () => {
  const told = async () => [...new Set((await table("notifications").find().toArray()).map((n) => String(n.userId)))].sort();

  it("by app or LINE, for any bill event or a friend request", async () => {
    const billId = await insertBill(oid(0x51));
    await notifyBillAddedYou({ billId, actorUserId: me });
    await notifyBillUpdated({ billId, actorUserId: me });
    await notifyBillClosed({ billId });
    await notifyFriendRequest({ targetUserId: gone, fromUserId: me });
    expect(await told()).toEqual([String(me), CAT]);
    expect(await table("notificationsettings").countDocuments({ userId: gone })).toBe(0);
    expect([...pushed]).toEqual(["U-cat"]);
  });

  it("the shared rule and both LINE senders refuse it, also with a LINE id a late write left", async () => {
    await User.collection.updateOne({ _id: gone }, { $set: { "line.userId": "U-gone", lineNotifyEnabled: true } });
    expect([await canReceiveNotices(gone), await canReceiveNotices(cat)]).toEqual([false, true]);
    expect(await pushToUserLine(GONE, "hello")).toMatchObject({ ok: false, reason: "not_recipient" });
    expect(await pushToUserLineWithImage(GONE, "hello", "x")).toMatchObject({ ok: false, reason: "not_recipient" });
    expect(pushed.size).toBe(0);
  });

  it("the daily summary skips it", async () => {
    await insertBill(oid(0x51), { participants: people("unpaid"), billStatus: "unpaid" });
    await table("notificationsettings").insertMany([gone, cat].map((userId) => ({ userId, dailySummaryEnabled: true })));
    await dailySummary(new Request("http://localhost", { headers: { authorization: "Bearer test-cron" } }));
    expect(await told()).toEqual([CAT]);
    expect([...pushed]).toEqual(["U-cat"]);
  });
});

describe("a deleted account cannot sign in", () => {
  const signIn = (username: string, password: string) => {
    const provider = authOptions.providers[0] as unknown as {
      options: { authorize: (c: Record<string, string>, req: { headers: Record<string, string> }) => Promise<unknown> };
    };
    return provider.options.authorize({ username, password }, { headers: {} });
  };

  it("there is one way to sign in, the email and password", () => {
    // Google or LINE sign-in would need the same refusal, and a row in this file.
    expect(authOptions.providers.map((p) => p.id)).toEqual(["credentials"]);
  });

  it("not with its new address, even if a password matched", async () => {
    await User.collection.updateOne({ _id: gone }, { $set: { password: await bcrypt.hash(PASSWORD, 4), disabledAt: null } });
    expect(await signIn(GONE_EMAIL, PASSWORD)).toBeNull();
    expect(await signIn("cat@example.com", PASSWORD)).toMatchObject({ id: CAT });
  });

  it("an open session ends, even if the suspension had been lifted", async () => {
    await User.collection.updateOne({ _id: gone }, { $set: { disabledAt: null, sessionsRevokedAt: null } });
    const check = (id: string) => authOptions.callbacks!.jwt!({ token: { id, authTime: Date.now() } } as never);
    await expect(check(GONE)).rejects.toThrow();
    await expect(check(CAT)).resolves.toMatchObject({ id: CAT });
  });

  it("forgot password sends nothing and stores no token", async () => {
    const ask = (email: string) => forgotPassword(new Request("http://localhost", { method: "POST", body: JSON.stringify({ email }) }));
    const known = await answer(await ask("cat@example.com"));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(await answer(await ask(GONE_EMAIL))).toEqual(known);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect((await User.collection.findOne({ _id: gone }))?.resetPasswordToken).toBeUndefined();
  });

  it("a reset link from before does nothing", async () => {
    const token = { resetPasswordExpiresAt: new Date(Date.now() + 1e6) };
    await User.collection.updateOne({ _id: gone }, { $set: { ...token, resetPasswordToken: hashToken("gone-token") } });
    const before = await User.collection.findOne({ _id: gone });
    const reset = (raw: string) => resetPassword(new Request("http://localhost", { method: "POST", body: JSON.stringify({ token: raw, password: "new password 2" }) }));
    expect((await reset("gone-token")).status).toBe(400);
    expect(await User.collection.findOne({ _id: gone })).toEqual(before);
    await User.collection.updateOne({ _id: cat }, { $set: { ...token, resetPasswordToken: hashToken("cat-token") } });
    expect((await reset("cat-token")).status).toBe(200);
  });

  it("a password change that was under way leaves no password on it", async () => {
    session(cat);
    const update = User.updateOne.bind(User);
    vi.spyOn(User, "updateOne").mockImplementationOnce(((...args: Parameters<typeof update>) => ({
      then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
        User.collection.updateOne({ _id: cat }, { $set: { deletedAt: new Date(), password: "deleted:x" } }).then(() => update(...args)).then(ok, fail),
    })) as never);
    await changePassword(new Request("http://localhost", { method: "POST", body: JSON.stringify({ currentPassword: PASSWORD, newPassword: "new password 2" }) }));
    expect((await User.collection.findOne({ _id: cat }))?.password).toBe("deleted:x");
  });

  it("a LINE account cannot be linked to it with a code from before", async () => {
    const send = async (userId: mongoose.Types.ObjectId, code: string, from: string) => {
      const codeHash = crypto.createHash("sha256").update(`test-salt:${code}`).digest("hex");
      await table("linelinkcodes").insertOne({ userId, codeHash, usedAt: null, expiresAt: new Date(Date.now() + 1e6) });
      const raw = JSON.stringify({ events: [{ type: "message", replyToken: "r", source: { type: "user", userId: from }, message: { type: "text", text: `LINK ${code}` } }] });
      const signature = crypto.createHmac("sha256", "test-secret").update(raw).digest("base64");
      return lineWebhook(new Request("http://localhost", { method: "POST", body: raw, headers: { "x-line-signature": signature } }));
    };
    await send(gone, "111111", "U-new");
    expect((await User.collection.findOne({ _id: gone }))?.line).toBeUndefined();
    expect(await table("auditlogs").countDocuments({ action: "LINE_LINKED" })).toBe(0);
    await send(me, "222222", "U-me");
    expect((await User.collection.findOne({ _id: me }))?.line.userId).toBe("U-me");
  });

  it("nobody can register an address that a deleted account gets", async () => {
    const sign = (email: string) =>
      register(request(undefined, { username: "New", email, password: PASSWORD, bank: "กสิกรไทย", bankAccountNumber: "1234567890" }));
    expect((await sign(`Deleted-${CAT}@Deleted.Invalid`)).status).toBe(400);
    expect(await User.countDocuments()).toBe(4);
    expect(await table("emailverifications").countDocuments()).toBe(0);
    expect((await sign("new@example.com")).status).toBe(202);
  });
});

describe("the admin lists leave it out", () => {
  beforeEach(() => session(admin, "admin"));

  it.each(["", "?state=suspended", "?role=user", `?q=${encodeURIComponent(DELETED_NAME)}`, "?q=deleted"])("users%s", async (query) => {
    const { body } = await answer(await adminUsers(new Request(`http://localhost/api/admin/users${query}`)));
    const ids = (body.items as Row[]).map((u) => u.id);
    expect(ids).not.toContain(GONE);
    expect(body.total).toBe(ids.length);
    if (query === "") expect(ids.sort()).toEqual([me, cat, admin].map(String).sort());
  });

  it("overview counts", async () => {
    await User.collection.updateOne({ _id: gone }, { $set: { "line.userId": "U-gone" } });
    const { body } = await answer(await adminOverview());
    expect(body.stats).toMatchObject({ totalUsers: 3, newUsersWeek: 2, suspendedUsers: 0, lineLinked: 1 });
  });
});

describe("a bill with a deleted person still works for the others", () => {
  it("opens in the history, and one they created shows their new name and no account", async () => {
    const mine = await insertBill(oid(0x51));
    const theirs = await insertBill(oid(0x52), { createdBy: gone });
    const list = await answer(await listBills());
    expect((list.body.bills as Row[]).map((b) => (b.createdBy as Row).name).sort()).toEqual(["Me", DELETED_NAME]);
    for (const id of [mine, theirs]) {
      const { status, body } = await answer(await openBill(request(), at(id)));
      expect(status).toBe(200);
      expect(((body.bill as Row).participants as Row[]).map((p) => [p.name, p.amount, p.paymentStatus])).toEqual([["Me", 30, "paid"], [DELETED_NAME, 30, "paid"], ["Cat", 30, "paid"]]);
    }
    const { body } = await answer(await openBill(request(), at(theirs)));
    expect((body.bill as Row).createdBy).toMatchObject({ name: DELETED_NAME, bank: "", bankAccountNumber: "", promptPayPhone: "" });
  });

  it("opens in the admin pages", async () => {
    const theirs = await insertBill(oid(0x52), { createdBy: gone });
    session(admin, "admin");
    const { body } = await answer(await adminBill(request(), at(theirs)));
    expect(body.bill).toMatchObject({ owner: { id: GONE, name: DELETED_NAME } });
    const list = await answer(await adminBills(new Request("http://localhost/api/admin/bills")));
    expect(list.body.items).toMatchObject([{ owner: { id: GONE, name: DELETED_NAME } }]);
  });

  // A page opened before the erasure still holds the old name.
  const stale = [
    { participantId: String(oid(0x1d1)), kind: "user", userId: String(me), name: "Me", amount: 30 },
    { participantId: String(oid(0x1d2)), kind: "user", userId: GONE, name: "Ann", amount: 30 },
    { participantId: String(oid(0x1d3)), kind: "user", userId: CAT, name: "Catherine", amount: 30 },
  ];
  const kept = ["Me", DELETED_NAME, "Catherine"];
  const draft = { stage: "draft", billStatus: "unpaid", participants: people("unpaid") };
  const items = [{ items: "Rice", qty: 1, unit_price: 90, price: 90 }];

  it("the owner's bill editor cannot write the old name back", async () => {
    const billId = await insertBill(oid(0x51));
    expect((await editBill(request(undefined, { title: "Trip 2", participants: stale }, "PATCH"), at(billId))).status).toBe(200);
    expect(await namesOn(billId)).toEqual(kept);
  });

  it.each([
    ["with the row's id", stale],
    ["without it", stale.map((p) => ({ ...p, participantId: undefined }))],
    ["with another row's id", stale.map((p, i) => (i === 1 ? { ...p, participantId: String(oid(0x1d3)) } : p))],
  ])("nor can a draft being saved, %s", async (_name, participants) => {
    const billId = await insertBill(oid(0x51), draft);
    expect((await saveDraft(request(undefined, { title: "Trip", items, participants, totalPrice: 90 }, "PATCH"), at(billId))).status).toBe(200);
    expect(await namesOn(billId)).toEqual(kept);
  });

  it("nor can the admin's bill form", async () => {
    const billId = await insertBill(oid(0x51));
    session(admin, "admin");
    const participants = stale.map(({ participantId, name }) => ({ _id: participantId, name }));
    expect((await adminEditBill(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ participants }) }), at(billId))).status).toBe(200);
    expect(await namesOn(billId)).toEqual(kept);
  });

  describe("no share is left open that nobody can pay or receive", () => {
    const id = oid(0x71);
    const rowId = (n: number) => String((people()[n] as { _id: unknown })._id);
    const admins = (body: unknown) => { session(admin, "admin"); return adminEditBill(new Request("http://localhost", { method: "PUT", body: JSON.stringify(body) }), at(id)); };
    const owners = (n: number, paymentStatus: string) => { session(me); return setPayment(request("http://localhost", { participantId: rowId(n), paymentStatus }, "PATCH"), at(id)); };
    const edit = (amounts: number[]) => {
      session(me);
      const participants = [me, gone, cat].map((userId, i) => ({ userId: String(userId), name: "x", amount: amounts[i] }));
      return editBill(request("http://localhost", { totalPrice: 90, splitType: "percentage", participants }, "PATCH"), at(id));
    };
    const stored = () => table("bills").findOne({ _id: id });

    it.each<[string, () => Promise<Response>]>([
      ["the Owner sets the deleted person back to unpaid", () => owners(1, "unpaid")],
      ["an Admin does", () => admins({ participants: [{ _id: rowId(1), paymentStatus: "unpaid" }] })],
      ["the Owner raises their share", () => edit([20, 40, 30])],
      ["an Admin raises their share", () => admins({ participants: [{ _id: rowId(0), amount: 20 }, { _id: rowId(1), amount: 40 }] })],
    ])("%s: 409, nothing written", async (_name, send) => {
      await insertBill(id);
      const before = await stored();
      const res = await answer(await send());
      expect([res.status, res.body.error]).toEqual([409, expect.stringContaining("ถูกลบ")]);
      expect(await stored()).toEqual(before);
      expect(await table("auditlogs").countDocuments()).toBe(0);
    });

    // An account can be deleted with an unpaid share of 0.00: nothing was owed.
    it.each<[string, () => Promise<Response>]>([
      ["the Owner", () => edit([30, 30, 30])],
      ["an Admin", () => admins({ participants: [{ _id: rowId(0), amount: 30 }, { _id: rowId(1), amount: 30 }] })],
    ])("an unpaid 0.00 share of theirs cannot be raised by %s", async (_name, send) => {
      await insertBill(id, { splitType: "percentage", participants: [row(me, "Me", 60), row(gone, DELETED_NAME, 0, "unpaid"), row(cat, "Cat", 30)] });
      const before = await stored();
      expect((await send()).status).toBe(409);
      expect(await stored()).toEqual(before);
    });

    it("a new title on an equal bill whose odd satang lies on another row than today's split saves, and moves no share", async () => {
      await insertBill(id, { totalPrice: 100.01, participants: [row(me, "Me", 33.33), row(gone, DELETED_NAME, 33.33), row(cat, "Cat", 33.35)] });
      session(me);
      const participants = [[me, 33.34], [gone, 33.34], [cat, 33.33]].map(([userId, amount]) => ({ userId: String(userId), name: "x", amount }));
      const res = await editBill(request("http://localhost", { title: "Trip 2", totalPrice: 100.01, splitType: "equal", participants }, "PATCH"), at(id));
      expect(res.status).toBe(200);
      const after = await stored();
      expect(after!.title).toBe("Trip 2");
      expect((after!.participants as Row[]).map((p) => [p.amount, p.paymentStatus])).toEqual([[33.33, "paid"], [33.33, "paid"], [33.35, "paid"]]);
    });

    it("on a deleted Owner's bill an Admin can set nobody back to unpaid: there is nobody to pay", async () => {
      await insertBill(id, { createdBy: gone });
      const before = await stored();
      expect((await admins({ participants: [{ _id: rowId(2), paymentStatus: "unpaid" }] })).status).toBe(409);
      expect(await stored()).toEqual(before);
    });

    it.each<[string, () => Promise<Response>]>([
      ["a living person can be set back to unpaid by the Owner", () => owners(2, "unpaid")],
      ["and by an Admin", () => admins({ participants: [{ _id: rowId(2), paymentStatus: "unpaid" }] })],
      ["the deleted person's share can be lowered", () => edit([40, 20, 30])],
      ["the form of an Admin that sends the stored statuses back saves", () => admins({ title: "Trip 2", participants: people().map((p) => ({ _id: String(p._id), paymentStatus: "paid", amount: 30 })) })],
    ])("%s", async (_name, send) => {
      await insertBill(id);
      expect((await send()).status).toBe(200);
    });
  });

  describe("a person whose erasure was refused half way (alive, but the bill shows the deleted name)", () => {
    const setCat = (more: Row) => User.collection.updateOne({ _id: cat }, { $set: more });
    const half = [row(me, "Me", 45), { ...row(cat, DELETED_NAME, 45), name: DELETED_NAME }];
    const typed = [stale[0], stale[2]].map((p) => ({ ...p, amount: 45 }));
    const routes: Array<[string, (billId: mongoose.Types.ObjectId) => Promise<Response>, Row]> = [
      ["the bill editor", (id) => editBill(request(undefined, { participants: typed }, "PATCH"), at(id)), {}],
      ["a saved draft", (id) => saveDraft(request(undefined, { title: "T", items, participants: typed, totalPrice: 90 }, "PATCH"), at(id)), draft],
      ["an opened draft", (id) => publishDraft(request(undefined, { title: "T", items, participants: typed, totalPrice: 90 }, "PATCH"), at(id)), draft],
      [
        "the admin's form",
        (id) => {
          session(admin, "admin");
          return adminEditBill(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ participants: typed.map((p) => ({ _id: p.participantId, name: p.name })) }) }), at(id));
        },
        {},
      ],
    ];
    it.each(routes)("can be given their name again by %s", async (_name, save, more) => {
      const billId = await insertBill(oid(0x51), { ...more, participants: half });
      expect((await save(billId)).status).toBe(200);
      expect(await namesOn(billId)).toEqual(["Me", "Catherine"]);
    });
    it.each(routes)("cannot, by %s, while an erasure has the account closed", async (_name, save, more) => {
      await setCat({ disabledAt: new Date() });
      const billId = await insertBill(oid(0x51), { ...more, participants: half });
      expect((await save(billId)).status).toBe(200);
      expect(await namesOn(billId)).toEqual(["Me", DELETED_NAME]);
    });
  });

  it("a draft is not opened while a deleted person is on it: nobody could be asked for that share", async () => {
    const billId = await insertBill(oid(0x51), draft);
    const publish = (participants: object[]) => publishDraft(request(undefined, { title: "Trip", items, participants, totalPrice: 90 }, "PATCH"), at(billId));
    const before = await table("bills").findOne({ _id: billId });
    const { status, body } = await answer(await publish(stale));
    expect([status, body.error]).toEqual([400, expect.stringContaining("ถูกลบ")]);
    expect(await table("bills").findOne({ _id: billId })).toEqual(before);
    expect(await table("notifications").countDocuments()).toBe(0);

    expect((await publish(stale.filter((p) => p.userId !== GONE))).status).toBe(200);
    expect(await namesOn(billId)).toEqual(["Me", "Catherine"]);
  });
});
