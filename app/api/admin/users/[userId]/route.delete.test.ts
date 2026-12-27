import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Only who is signed in, the Cloudinary client and the mailer are mocks. The
// routes, authOptions, mongoose and the database are real; the network is off.
const { getServerSession, destroy, sendMail } = vi.hoisted(() => {
  process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
  return { getServerSession: vi.fn(), destroy: vi.fn(), sendMail: vi.fn() };
});
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy } } }));
vi.mock("@/lib/mailer", () => ({ isEmailConfigured: () => true, sendPasswordResetEmail: sendMail, sendRegistrationConfirmEmail: sendMail }));
vi.mock("@/lib/afterResponse", () => ({ afterResponse: (_name: string, work: () => Promise<unknown>) => void work() }));

import AdminGuard from "@/models/adminGuard";
import AuditLog from "@/models/auditLog";
import Bill from "@/models/bill";
import User from "@/models/user";
import { authOptions } from "@/lib/authOptions";
import { hashToken } from "@/lib/tokens";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { DELETE, GET, PATCH } from "@/app/api/admin/users/[userId]/route";
import { GET as exportUser } from "@/app/api/admin/users/[userId]/export/route";
import { GET as guestBill } from "@/app/api/guest/access/[token]/bill/route";
import { GET as listBills, POST as createBill } from "@/app/api/bills/route";
import { PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { PATCH as markPaid } from "@/app/api/bills/[billId]/participants/route";
import { PATCH as saveDraft } from "@/app/api/bills/[billId]/draft/route";
import { PATCH as publishDraft } from "@/app/api/bills/[billId]/publish/route";
import { POST as createDraft } from "@/app/api/bills/draft/route";
import { GET as contacts } from "@/app/api/users/route";
import { GET as notices } from "@/app/api/notifications/route";
import { POST as register } from "@/app/api/register/route";
import { POST as verifyEmail } from "@/app/api/auth/verify-email/route";

const DELETED_NAME = "ผู้ใช้ที่ถูกลบ";
const ANN_EMAIL = "ann@example.com";
const PASSWORD = "correct horse 1";

type Row = Record<string, unknown>;
type Answer = { status: number; body: { ok: boolean; error?: string; changed?: boolean; deleted?: boolean; bills?: Array<{ id: string; title: string }> } };

const oid = (n: number) => new mongoose.Types.ObjectId(n.toString(16).padStart(24, "c"));
const admin = oid(0xa1);
const boss = oid(0xa2);
const ann = oid(0xb1);
const bob = oid(0xb2);
const gig = oid(0xb3);
const trip = oid(0xc1);
const dinner = oid(0xc2);
const ANN = String(ann);
const users = () => User.collection;
const table = (name: string) => mongoose.connection.db!.collection(name);
const emailOf = (id: mongoose.Types.ObjectId | string) => (String(id) === String(admin) ? "admin@example.com" : "boss@example.com");

/** Everything stored except the lock and the rate limit counters. */
async function stored(): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {};
  for (const c of await mongoose.connection.db!.collections()) {
    if (["adminguards", "ratelimits"].includes(c.collectionName)) continue;
    const rows = await c.find({}).sort({ _id: 1 }).toArray();
    if (rows.length > 0) out[c.collectionName] = rows;
  }
  return out;
}

async function call(handler: typeof PATCH, method: string, actor: mongoose.Types.ObjectId, target: string, body?: unknown): Promise<Answer> {
  getServerSession.mockResolvedValueOnce({ user: { id: String(actor), email: emailOf(actor), role: "admin" } });
  const req = new Request(`http://localhost/api/admin/users/${target}`, {
    method,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const res = await handler(req, { params: Promise.resolve({ userId: target }) });
  return { status: res.status, body: await res.json() };
}
const remove = (target: string = ANN, confirmEmail: unknown = ANN_EMAIL, actor = admin) =>
  call(DELETE, "DELETE", actor, target, { confirmEmail });
const patch = (target: string, body: object, actor = admin) => call(PATCH, "PATCH", actor, target, body);

const participant = (userId: mongoose.Types.ObjectId, name: string, paymentStatus = "paid", more: Row = {}): Row => ({
  _id: new mongoose.Types.ObjectId(), kind: "user", userId, name, amount: 100, paymentStatus, ...more,
});
const slip = (id: string) => ({
  imageUrl: `https://res.cloudinary.com/test-cloud/image/upload/v1700000000/${id}.jpg`, publicId: id, provider: "slipok", reference: `REF-${id}`, verified: true,
});
const bill = (_id: mongoose.Types.ObjectId, title: string, createdBy: mongoose.Types.ObjectId, participants: Row[]): Row => ({
  _id, title, createdBy, participants, items: [{ items: "Rice", price: 300 }], totalPrice: 300, splitType: "equal", stage: "active",
  billStatus: "paid", createdAt: new Date("2026-11-01"), __v: 0,
});

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  await clearTestMongo();
  getServerSession.mockReset();
  sendMail.mockReset().mockResolvedValue({ delivered: true });
  destroy.mockReset().mockResolvedValue({ result: "ok" });
  vi.stubGlobal("fetch", async () => {
    throw new Error("network is off in tests");
  });
  await Promise.all([User.init(), AdminGuard.init()]);
  const password = await bcrypt.hash(PASSWORD, 4);
  await users().insertMany([
    { _id: admin, name: "Admin", email: "admin@example.com", password: "x", role: "admin", disabledAt: null },
    { _id: boss, name: "Boss", email: "boss@example.com", password: "x", role: "admin", disabledAt: null },
    {
      _id: ann, name: "Ann", email: ANN_EMAIL, password, role: "user", bank: "KBANK", bankAccountNumber: "1234567890", promptPayPhone: "0812345678",
      line: { userId: "U-ann", linkedAt: new Date() }, lineNotifyEnabled: true, resetPasswordToken: hashToken("ann-reset"),
      resetPasswordExpiresAt: new Date(Date.now() + 1e6), passwordChangedAt: new Date("2026-05-01"), passwordChangeKeyHash: "k",
      createdAt: new Date("2026-03-01"), updatedAt: new Date("2026-04-01"), __v: 3,
      // Written by the User schema of afc25aa to 0e4e286; no schema knows them now.
      friends: [bob], friendRequests: { incoming: [bob], outgoing: [] },
    },
    { _id: bob, name: "Bob", email: "bob@example.com", password: "x", role: "user", bank: "SCB", bankAccountNumber: "9876543210" },
  ]);
  await Bill.collection.insertMany([
    bill(trip, "Trip", ann, [
      participant(ann, "Ann"),
      participant(bob, "Bob", "paid", { slipInfo: slip("smartbill/slips/bob") }),
      { _id: new mongoose.Types.ObjectId(), kind: "guest", guestId: gig, name: "Gig", amount: 100, paymentStatus: "paid" },
    ]),
    bill(dinner, "Dinner", bob, [participant(bob, "Bob"), participant(ann, "Ann", "paid", { slipInfo: slip("smartbill/slips/ann") })]),
  ]);
  await table("friendrelations").insertMany([
    { pairKey: "1", requesterId: ann, addresseeId: bob, status: "accepted" },
    { pairKey: "2", requesterId: admin, addresseeId: ann, status: "rejected" },
    { pairKey: "3", requesterId: bob, addresseeId: admin, status: "pending" },
  ]);
  await table("notifications").insertMany([
    { userId: ann, type: "BILL_CLOSED", title: "t", message: "m", isRead: false },
    { userId: bob, type: "FRIEND_REQUEST", title: "Ann", message: "m", fromUserId: ann, friendRequestStatus: "pending", isRead: false },
    { userId: bob, type: "BILL_CLOSED", title: "t", message: "m", isRead: false },
  ]);
  await table("notificationsettings").insertMany([{ userId: ann, dailySummaryEnabled: true }, { userId: bob, dailySummaryEnabled: true }]);
  await table("linelinkcodes").insertMany([
    { userId: ann, codeHash: "a", expiresAt: new Date(Date.now() + 1e6), usedAt: null },
    { userId: ann, codeHash: "b", expiresAt: new Date(Date.now() + 1e6), usedAt: new Date() },
    { userId: bob, codeHash: "c", expiresAt: new Date(Date.now() + 1e6), usedAt: null },
  ]);
  await table("invites").insertMany([
    { billId: trip, participantId: gig, createdBy: ann, revoked: false, tokenHash: "h1" },
    { billId: trip, participantId: gig, createdBy: ann, tokenHash: "h2" },
    { billId: dinner, participantId: gig, createdBy: bob, revoked: false, tokenHash: "h3" },
  ]);
  await table("guestaccesslinks").insertOne({ guestId: gig, billId: trip, tokenHash: hashToken("gig-token"), isActive: true });
  await table("auditlogs").insertMany([
    { actorId: ANN, actorEmail: ANN_EMAIL, action: "LOGIN", targetType: "user", targetId: ANN, ip: "203.0.113.9", userAgent: "B", meta: {}, createdAt: new Date() },
    { actorId: String(admin), actorEmail: "admin@example.com", action: "ADMIN_USER_SUSPENDED", targetType: "user", targetId: ANN, ip: null, meta: { name: "Ann", reason: "r" }, createdAt: new Date() },
  ]);
});

const deletionRows = () => AuditLog.find({ action: "ADMIN_USER_DELETED" }).lean();
const activeAdmins = () => User.countDocuments({ role: "admin", disabledAt: null });

/** The credentials sign-in of the login page. */
function signIn(username: string, password: string) {
  const provider = authOptions.providers[0] as unknown as {
    options: { authorize: (c: Record<string, string>, req: { headers: Record<string, string> }) => Promise<{ id: string } | null> };
  };
  return provider.options.authorize({ username, password }, { headers: {} });
}
const checkSession = (id: string, extra: object = {}) =>
  authOptions.callbacks!.jwt!({ token: { id, email: ANN_EMAIL, authTime: Date.now() + 60_000 }, ...extra } as never);

describe("DELETE /api/admin/users/[userId]: a correct request", () => {
  it("leaves exactly the tombstone of D6, whatever the row held", async () => {
    const start = Date.now();
    expect(await remove()).toEqual({ status: 200, body: { ok: true } });

    const row = (await users().findOne({ _id: ann })) as Row;
    const { password, deletedAt, ...rest } = row as { password: string; deletedAt: Date } & Row;
    expect(rest).toEqual({
      _id: ann, name: DELETED_NAME, email: `deleted-${ANN}@deleted.invalid`, bank: "", bankAccountNumber: "", role: "user",
      lineNotifyEnabled: false, resetPasswordToken: null, resetPasswordExpiresAt: null, passwordChangedAt: null, passwordChangeKeyHash: null,
      disabledAt: deletedAt, sessionsRevokedAt: deletedAt, createdAt: new Date("2026-03-01"), updatedAt: deletedAt, __v: 0,
    });
    expect(deletedAt.getTime()).toBeGreaterThanOrEqual(start);
    expect(await bcrypt.compare(PASSWORD, password)).toBe(false);
    expect(password.length).toBeGreaterThan(30);
  });

  it("ends the open session at its next request, also one that shows a keep-session key", async () => {
    await expect(checkSession(ANN)).resolves.toMatchObject({ id: ANN });
    await remove();
    await expect(checkSession(ANN)).rejects.toThrow("Account no longer exists");
    await expect(checkSession(ANN, { trigger: "update", session: { passwordChangeKey: "k" } })).rejects.toThrow("Account no longer exists");
  });

  it("refuses the old email and password, as for an address with no account", async () => {
    await expect(signIn(ANN_EMAIL, PASSWORD)).resolves.toMatchObject({ id: ANN });
    await remove();
    await expect(signIn(ANN_EMAIL, PASSWORD)).resolves.toBeNull();
    expect(await AuditLog.findOne({ action: "LOGIN_FAILED" }).lean()).toMatchObject({ targetId: null, meta: { email: "a***@example.com", reason: "no account" } });
  });

  it("lets the old email, name, account number and PromptPay number register again, as an account that inherits nothing", async () => {
    await remove();
    const res = await register(
      new NextRequest("http://localhost/api/register", {
        method: "POST",
        body: JSON.stringify({ username: "Ann", email: ANN_EMAIL, password: PASSWORD, bank: "กสิกรไทย", bankAccountNumber: "1234567890", promptPayPhone: "0812345678" }),
      }),
    );
    expect(res.status).toBe(202);
    // Mailed after the answer.
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalled());
    const token = new URL(sendMail.mock.lastCall![0].confirmUrl).searchParams.get("token");
    const confirmed = await verifyEmail(new Request("http://localhost", { method: "POST", body: JSON.stringify({ token }) }));
    expect(confirmed.status).toBe(200);
    const again = (await User.findOne({ email: ANN_EMAIL }).lean())!;
    expect(String(again._id)).not.toBe(ANN);
    expect(again.role).toBe("user");

    const session = { user: { id: String(again._id), email: ANN_EMAIL, name: "Ann", role: "user" } };
    getServerSession.mockResolvedValue(session);
    expect((await (await listBills()).json()).bills).toEqual([]);
    const known = await (await contacts(new NextRequest("http://localhost/api/users?scope=contacts"))).json();
    expect(known.users.map((u: { _id: string }) => u._id)).toEqual([String(again._id)]);
    expect(await (await notices(new Request("http://localhost/api/notifications?filter=all"))).json()).toMatchObject({ items: [], unreadCount: 0 });
  });

  it("removes friend relations, notices, settings and link codes of the person, revokes their invites, and touches nobody else's", async () => {
    await remove();
    expect((await table("friendrelations").find().toArray()).map((r) => r.pairKey)).toEqual(["3"]);
    const left = await table("notifications").find().toArray();
    expect(left.map((n) => String(n.userId))).toEqual([String(bob), String(bob)]);
    expect(left.some((n) => "fromUserId" in n)).toBe(false);
    expect((await table("notificationsettings").find().toArray()).map((s) => String(s.userId))).toEqual([String(bob)]);
    expect((await table("linelinkcodes").find().toArray()).map((c) => c.codeHash)).toEqual(["c"]);
    expect((await table("invites").find().sort({ tokenHash: 1 }).toArray()).map((i) => [i.tokenHash, i.revoked])).toEqual([["h1", true], ["h2", true], ["h3", false]]);
  });

  it("a guest's link still opens the settled bill, under the deleted person's new name", async () => {
    await remove();
    const res = await guestBill(new NextRequest("http://localhost/x"), { params: Promise.resolve({ token: "gig-token" }) });
    expect(res.status).toBe(200);
    const { bill: seen } = await res.json();
    expect(seen).toMatchObject({ title: "Trip", billStatus: "paid", createdBy: { name: DELETED_NAME, bank: "", bankAccountNumber: "", promptPayPhone: "" } });
    expect(seen.participants.map((p: Row) => p.name)).toEqual([DELETED_NAME, "Bob", "Gig"]);
  });

  it("writes ADMIN_USER_DELETED once, with counts only", async () => {
    await remove();
    const rows = await deletionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: String(admin), actorEmail: "admin@example.com", targetType: "user", targetId: ANN });
    expect(rows[0].meta).toEqual({ bills: 2, drafts: 0, pictures: 2 });
  });

  it("leaves no name, email, number or LINE id of the person in any row", async () => {
    await remove();
    // A notice's stored text is kept (D10).
    const text = JSON.stringify({ ...(await stored()), notifications: [] });
    for (const trace of ['"Ann"', ANN_EMAIL, "1234567890", "0812345678", "U-ann", "203.0.113.9"]) expect(text).not.toContain(trace);
  });

  it("deletes a suspended account and an account in the oldest shape", async () => {
    await users().updateOne({ _id: ann }, { $set: { disabledAt: new Date("2026-06-01") } });
    expect((await remove()).status).toBe(200);
    const old = oid(0xd1);
    await users().insertOne({ _id: old, name: "Old", email: "old@example.com", password: "x", bank: "b", bankAccountNumber: "1" });
    expect((await remove(String(old), "old@example.com")).status).toBe(200);
    expect(await users().findOne({ _id: old })).toMatchObject({ name: DELETED_NAME, deletedAt: expect.any(Date) });
    expect(await users().findOne({ _id: old })).not.toHaveProperty("createdAt");
  });

  it("does the whole job for an id in capitals, and stores the id in the trail in its one spelling", async () => {
    expect((await remove(ANN.toUpperCase())).status).toBe(200);
    expect((await deletionRows())[0].targetId).toBe(ANN);
    expect((await User.findById(ann).lean())?.deletedAt).toBeInstanceOf(Date);
  });

  it("another Admin is deletable while a second active admin exists", async () => {
    expect((await remove(String(boss), "boss@example.com")).status).toBe(200);
    expect(await activeAdmins()).toBe(1);
    expect(await User.countDocuments({ role: "admin" })).toBe(1);
  });
});

describe("DELETE: refusals write nothing", () => {
  const untouched = async (run: () => Promise<Answer>, status: number, error: RegExp | string, more: object = {}) => {
    const before = await stored();
    const { status: got, body } = await run();
    expect([got, body.ok]).toEqual([status, false]);
    expect(body.error).toMatch(error);
    expect(body).toMatchObject(more);
    expect(await stored()).toEqual(before);
    return body;
  };

  const emails: Array<[string, unknown]> = [
    ["wrong", "bob@example.com"],
    ["missing", undefined],
    ["empty", ""],
    ["in other letters", "ANN@example.com"],
    ["with a space", " ann@example.com"],
    ["not a text", { $ne: "" }],
    ["a list", [ANN_EMAIL]],
  ];
  it.each(emails)("email %s: 400", async (_name, typed) => {
    // The same call with the right email deletes, so the email alone refuses.
    await untouched(() => remove(ANN, typed === undefined ? null : typed), 400, "อีเมล");
    expect(destroy).not.toHaveBeenCalled();
    expect((await remove()).status).toBe(200);
  });

  it.each(["", "not json", "null", "[]"])("body %j: 400", async (raw) => {
    await untouched(() => call(DELETE, "DELETE", admin, ANN, raw), 400, "อีเมล");
  });

  it.each([["as stored", String(admin)], ["in capitals", String(admin).toUpperCase()]])("own account, id %s: 409", async (_name, id) => {
    await untouched(() => remove(id, "admin@example.com"), 409, "ลบบัญชีของตัวเองไม่ได้");
  });

  it("last active admin: 409, also for an actor whose own rights ended", async () => {
    await users().updateOne({ _id: admin }, { $set: { disabledAt: new Date() } });
    await untouched(() => remove(String(boss), "boss@example.com"), 409, "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน");
  });

  it("an actor demoted since the session was read: 403", async () => {
    await users().updateOne({ _id: admin }, { $set: { role: "user" } });
    await untouched(() => remove(), 403, "สำหรับผู้ดูแลระบบเท่านั้น");
  });

  it("an id that is nobody's, or no id: 404", async () => {
    await untouched(() => remove(String(oid(0xee))), 404, "ไม่พบผู้ใช้นี้");
    await untouched(() => remove("abc"), 404, "ไม่พบผู้ใช้นี้");
  });

  it.each([
    ["someone owes them", trip, 1, "Trip"],
    ["a guest owes them", trip, 2, "Trip"],
    ["they owe", dinner, 1, "Dinner"],
  ] as const)("open money (%s): 409 with the bill list", async (_name, billId, index, title) => {
    await Bill.collection.updateOne({ _id: billId }, { $set: { [`participants.${index}.paymentStatus`]: "unpaid" } });
    const body = await untouched(() => remove(), 409, "ค้าง", { changed: false, bills: [{ id: String(billId), title }] });
    expect(body.error).not.toMatch("บางส่วน");
    expect(destroy).not.toHaveBeenCalled();
  });

  it("a Cloudinary failure: 502, nothing written, and a second request finishes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    destroy.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
    const body = await untouched(() => remove(), 502, "รูป", { changed: true });
    // A call that failed may still have worked: no claim either way, and what to do.
    expect(body.error).toMatch("สั่งลบอีกครั้ง");
    expect(body.error).toMatch("อาจถูกลบไปแล้ว");
    expect((await remove()).status).toBe(200);
    expect(await deletionRows()).toHaveLength(1);
  });

  it("a Cloudinary failure after one picture went: no row changed, one audit row with counts only", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    destroy.mockResolvedValueOnce({ result: "ok" }).mockRejectedValueOnce(new Error("down"));
    const before = await stored();
    const { status, body } = await remove();
    expect([status, body.changed]).toEqual([502, true]);
    expect(body.error).toMatch("ข้อมูลบางส่วนถูกลบไปแล้ว");
    const trace = await AuditLog.find({ action: "ADMIN_USER_DELETE_STOPPED" }).lean();
    expect(trace).toMatchObject([{ actorId: String(admin), targetType: "user", targetId: ANN }]);
    expect(trace[0].meta).toEqual({ bills: 0, drafts: 0, pictures: 1 });
    await AuditLog.deleteMany({ action: "ADMIN_USER_DELETE_STOPPED" });
    expect(await stored()).toEqual(before);
    expect((await remove()).status).toBe(200);
    expect(await deletionRows()).toHaveLength(1);
  });

  it("a picture another person's bill shows too: 409, naming that bill", async () => {
    await Bill.collection.insertOne(bill(oid(0xc9), "Copy", bob, [participant(bob, "Bob", "paid", { slipInfo: slip("smartbill/slips/ann") })]));
    await untouched(() => remove(), 409, "รูป", { changed: false, bills: [{ id: String(oid(0xc9)), title: "Copy" }] });
  });

  it("the lock held by another request: 503", async () => {
    await AdminGuard.create({ key: "last-admin", owner: "someone", expiresAt: new Date(Date.now() + 60_000) });
    await untouched(() => remove(), 503, "ลองอีกครั้ง");
  }, 15_000);
});

describe("DELETE: a run that stops half way is finished by a second request", () => {
  const silent = () => vi.spyOn(console, "error").mockImplementation(() => undefined);
  type Statics = Record<string, (...args: unknown[]) => unknown>;
  const failOnce = (model: unknown, method: string) =>
    vi.spyOn(model as Statics, method).mockImplementationOnce(() => {
      throw new Error("database down");
    });

  it.each([
    ["the names on the bills", () => Bill, "updateMany"],
    ["the drafts", () => Bill, "deleteMany"],
    ["the friends", () => mongoose.models.FriendRelation, "deleteMany"],
    ["the notices", () => mongoose.models.Notification, "deleteMany"],
    ["the invites", () => mongoose.models.Invite, "updateMany"],
    ["the tombstone", () => User, "replaceOne"],
  ] as const)("stopped at %s", async (_name, model, method) => {
    silent();
    failOnce(model(), method);
    const first = await remove();
    expect(first.status).toBe(500);
    expect(first.body).toMatchObject({ ok: false, changed: true });
    expect(first.body.error).toMatch("สั่งลบอีกครั้ง");
    // Not left suspended.
    expect(await User.countDocuments({ _id: ann, email: ANN_EMAIL, disabledAt: null })).toBe(1);
    expect(await deletionRows()).toHaveLength(0);

    expect((await remove()).status).toBe(200);
    expect(await users().findOne({ _id: ann })).toMatchObject({ name: DELETED_NAME, deletedAt: expect.any(Date) });
    expect(await table("friendrelations").countDocuments()).toBe(1);
    expect(await deletionRows()).toHaveLength(1);
  });

  it("stopped after the tombstone, before the audit row: says so, and the second request writes the row", async () => {
    silent();
    failOnce(AuditLog, "create");
    const first = await remove();
    expect([first.status, first.body.changed, first.body.deleted]).toEqual([500, true, true]);
    expect(await deletionRows()).toHaveLength(0);

    expect((await remove()).status).toBe(200);
    expect(await deletionRows()).toHaveLength(1);
    expect((await remove()).status).toBe(409);
    expect(await deletionRows()).toHaveLength(1);
  });

  it("a deletion whose audit row has expired gets no second one", async () => {
    await remove();
    const long = new Date(Date.now() - 366 * 24 * 60 * 60 * 1000);
    await users().updateOne({ _id: ann }, { $set: { deletedAt: long } });
    await AuditLog.collection.deleteMany({});
    expect((await remove()).status).toBe(409);
    expect(await deletionRows()).toHaveLength(0);
  });

  it.each(["while the pictures go", "once the account is closed"])("open money that appears %s: says that a part is gone, and the account can be used again", async (when) => {
    const late = { ...bill(oid(0xc8), "Late", bob, [participant(bob, "Bob"), participant(ann, "Ann", "unpaid")]), billStatus: "unpaid" };
    if (when === "while the pictures go") {
      destroy.mockImplementationOnce(async () => {
        await Bill.collection.insertOne(late);
        return { result: "ok" };
      });
    } else {
      // The first write to an account is the one that closes it.
      const update = User.updateOne.bind(User);
      vi.spyOn(User, "updateOne").mockImplementationOnce(((...args: Parameters<typeof update>) => ({
        then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
          update(...args).then(async (v) => (await Bill.collection.insertOne(late), v)).then(ok, fail),
      })) as never);
    }
    const { status, body } = await remove();
    expect(status).toBe(409);
    expect(body).toMatchObject({ changed: true, bills: [{ title: "Late" }] });
    const [trace] = await AuditLog.find({ action: "ADMIN_USER_DELETE_STOPPED" }).lean();
    // The bill that came during the pictures had the name replaced as well.
    expect(trace.meta).toEqual({ bills: when === "while the pictures go" ? 3 : 2, drafts: 0, pictures: 2 });
    expect(body.error).toMatch("บางส่วน");
    expect(await User.countDocuments({ _id: ann, email: ANN_EMAIL, disabledAt: null })).toBe(1);
    await expect(checkSession(ANN)).resolves.toMatchObject({ id: ANN });
  });

  it("a suspended account stays suspended after a refusal", async () => {
    const since = new Date("2026-06-01");
    await users().updateOne({ _id: boss }, { $set: { disabledAt: since } });
    destroy.mockResolvedValue({ result: "ok" });
    await Bill.collection.insertOne({ ...bill(oid(0xe9), "B", boss, []), receiptImageUrl: slip("smart-bill/receipts/b").imageUrl });
    destroy.mockImplementationOnce(async () => {
      await users().updateOne({ _id: admin }, { $set: { role: "user" } });
      return { result: "ok" };
    });
    expect((await remove(String(boss), "boss@example.com")).body).toMatchObject({ ok: false, changed: true });
    expect(await users().findOne({ _id: boss })).toMatchObject({ email: "boss@example.com", disabledAt: since });
  });

  it("an account a killed run left closed: the next refusal says that it is suspended and how to undo it", async () => {
    await users().updateOne({ _id: ann }, { $set: { disabledAt: new Date() } });
    const wrong = await remove(ANN, "x@example.com");
    await Bill.collection.updateOne({ _id: trip }, { $set: { "participants.1.paymentStatus": "unpaid" } });
    for (const { status, body } of [wrong, await remove()]) {
      expect([400, 409]).toContain(status);
      expect(body.error).toMatch("ถูกระงับ");
      expect(body.error).toMatch("คืนสิทธิ์การใช้งาน");
    }
  });

  it("a run that throws after removing something leaves an audit row with counts only", async () => {
    silent();
    failOnce(User, "replaceOne");
    expect((await remove()).body.error).toMatch("ข้อมูลบางส่วนถูกลบไปแล้ว");
    const trace = await AuditLog.find({ action: "ADMIN_USER_DELETE_STOPPED" }).lean();
    expect(trace.map((row) => row.meta)).toEqual([{ bills: 2, drafts: 0, pictures: 2 }]);
  });

  it("a run that throws once the account is gone says that it is deleted, not that it failed; the next one finishes", async () => {
    silent();
    const invites = mongoose.models.Invite;
    let calls = 0;
    const real = invites.updateMany.bind(invites);
    vi.spyOn(invites, "updateMany").mockImplementation(((...args: Parameters<typeof real>) => {
      if (++calls === 2) throw new Error("gone");
      return real(...args);
    }) as never);
    const { status, body } = await remove();
    expect((await users().findOne({ _id: ann }))?.deletedAt).toBeTruthy();
    expect([status, body.deleted]).toEqual([500, true]);
    expect(body.error).toMatch(/^ลบบัญชีแล้ว/);
    expect(body.error).not.toMatch(/ลบไม่เสร็จ|บางส่วน/);
    expect((await remove()).status).toBe(200);
  });

  it("a run that throws before the account is gone does not say that it is deleted", async () => {
    silent();
    failOnce(User, "replaceOne");
    expect((await remove()).body).not.toHaveProperty("deleted");
  });

  it("a picture that fails on a deleted account: does not say that the account is still there", async () => {
    silent();
    await remove();
    await Bill.collection.insertOne(bill(oid(0xdd), "Late", bob, [participant(bob, "Bob"), participant(ann, "Ann", "paid", { slipInfo: slip("smartbill/slips/late") })]));
    destroy.mockRejectedValue(new Error("down"));
    const { status, body } = await remove();
    expect([status, body.deleted]).toEqual([502, true]);
    expect(body.error).toMatch("บัญชีนี้ถูกลบแล้ว");
    expect(body.error).not.toMatch("ยังไม่ถูกลบ");
  });

  it("a suspended account stays suspended when the run throws", async () => {
    silent();
    const since = new Date("2026-06-01");
    await users().updateOne({ _id: ann }, { $set: { disabledAt: since } });
    failOnce(mongoose.models.FriendRelation, "deleteMany");
    const { status, body } = await remove();
    expect(status).toBe(500);
    expect(body.error).toMatch("ถูกระงับ");
    expect((await users().findOne({ _id: ann }))?.disabledAt).toEqual(since);
  });

  it("a second DELETE answers 409 and changes nothing", async () => {
    await remove();
    const before = await stored();
    for (const typed of [ANN_EMAIL, `deleted-${ANN}@deleted.invalid`]) {
      const { status, body } = await remove(ANN, typed);
      expect([status, body.error]).toEqual([409, "บัญชีนี้ถูกลบแล้ว"]);
    }
    expect(await stored()).toEqual(before);
  });

  it("two requests at once delete once and write one audit row", async () => {
    const both = await Promise.all([remove(), remove(ANN, ANN_EMAIL, boss)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await deletionRows()).toHaveLength(1);
  });
});

describe("DELETE: at least one active admin stays", () => {
  /** A receipt on a bill of each admin, so that a deletion has a picture to wait for. */
  const receipt = (n: number, owner: mongoose.Types.ObjectId, id: string) =>
    ({ ...bill(oid(n), id, owner, [participant(owner, "x")]), receiptImageUrl: slip(id).imageUrl, receiptImagePublicId: id });
  const bossPicture = "smart-bill/receipts/boss";
  const adminPicture = "smart-bill/receipts/admin";
  beforeEach(() => Bill.collection.insertMany([receipt(0xe1, boss, bossPicture), receipt(0xe2, admin, adminPicture)]));
  const loseLock = () => AdminGuard.collection.updateMany({}, { $set: { expiresAt: new Date(0) } });

  it("two Admins deleting each other at once: one is deleted, one stays active", async () => {
    const both = await Promise.all([remove(String(boss), "boss@example.com", admin), remove(String(admin), "admin@example.com", boss)]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await activeAdmins()).toBe(1);
    // The one who stayed lost nothing: their picture was never asked for.
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("also when the lock ran out while the pictures were being destroyed", async () => {
    let second: Answer | undefined;
    destroy.mockImplementation(async (id: string) => {
      if (id === bossPicture) {
        await loseLock();
        second = await remove(String(admin), "admin@example.com", boss);
      }
      return { result: "ok" };
    });
    const first = await remove(String(boss), "boss@example.com", admin);
    expect(second?.status).toBe(200);
    expect([first.status, first.body.changed]).toEqual([503, true]);
    expect(first.body.error).toMatch("บางส่วน");
    expect(await activeAdmins()).toBe(1);
    expect(await users().findOne({ _id: boss })).toMatchObject({ email: "boss@example.com", role: "admin", disabledAt: null });
  });

  it("also when the lock runs out after the last check: the other admin's request counts the one being deleted as gone", async () => {
    const replace = User.replaceOne.bind(User);
    let other: Answer | undefined;
    vi.spyOn(User, "replaceOne").mockImplementationOnce(((...args: Parameters<typeof replace>) => ({
      then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
        loseLock()
          .then(() => patch(String(admin), { action: "suspend" }, boss))
          .then((answer) => {
            other = answer;
            return replace(...args);
          })
          .then(ok, fail),
    })) as never);
    expect((await remove(String(boss), "boss@example.com", admin)).status).toBe(200);
    expect(other?.status).toBe(409);
    expect(await activeAdmins()).toBe(1);
  });

  it("an actor demoted while the pictures go: refused, and the other account can be used again", async () => {
    destroy.mockImplementationOnce(async () => {
      await users().updateOne({ _id: admin }, { $set: { role: "user" } });
      return { result: "ok" };
    });
    const { status, body } = await remove(String(boss), "boss@example.com", admin);
    expect([status, body.changed]).toEqual([409, true]);
    expect(await activeAdmins()).toBe(1);
  });
});

describe("the other admin actions", () => {
  const actions = [{ action: "set-role", role: "admin" }, { action: "suspend" }, { action: "restore" }, { action: "revoke-sessions" }, { action: "send-reset-link" }];

  it.each(actions)("PATCH $action on a deleted account: 409, nothing written, no mail", async (body) => {
    await remove();
    const before = await stored();
    expect(await patch(ANN, body)).toEqual({ status: 409, body: { ok: false, error: "บัญชีนี้ถูกลบแล้ว" } });
    expect(await stored()).toEqual(before);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each(actions)("PATCH $action writes nothing when the account was deleted after it was read", async (body) => {
    if (body.action === "restore") await users().updateOne({ _id: ann }, { $set: { disabledAt: new Date() } });
    const read = User.findById.bind(User);
    vi.spyOn(User, "findById").mockImplementationOnce(((...args: Parameters<typeof read>) => {
      const query = read(...args);
      const then = query.then.bind(query);
      const lean = query.lean.bind(query);
      query.lean = ((...more: []) => {
        lean(...more);
        return query;
      }) as never;
      query.then = ((ok: never, fail: never) => then(async (row) => (await remove(ANN, ANN_EMAIL, boss), row)).then(ok, fail)) as never;
      return query;
    }) as never);
    const { status } = await patch(ANN, body);
    expect(status).toBe(409);
    expect(await users().findOne({ _id: ann })).toMatchObject({ role: "user", disabledAt: expect.any(Date), resetPasswordToken: null });
    expect((await AuditLog.find({ actorId: String(admin), createdAt: { $gte: new Date(Date.now() - 5000) }, action: { $ne: "ADMIN_USER_SUSPENDED" } }).lean())).toEqual([]);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([{ action: "set-role", role: "user" }, { action: "suspend" }, { action: "revoke-sessions" }])(
    "PATCH $action on one's own id in capitals: 409, nothing written",
    async (body) => {
      const before = await stored();
      expect((await patch(String(admin).toUpperCase(), body)).status).toBe(409);
      expect(await stored()).toEqual(before);
    },
  );

  it("PATCH stores the id in the trail in its one spelling", async () => {
    expect((await patch(ANN.toUpperCase(), { action: "revoke-sessions" })).status).toBe(200);
    expect(await AuditLog.findOne({ action: "ADMIN_SESSIONS_REVOKED" }).lean()).toMatchObject({ targetId: ANN });
  });

  it("the detail page of a deleted account still opens, with the time of deletion", async () => {
    await remove();
    const { status, body } = await call(GET as never, "GET", admin, ANN);
    expect(status).toBe(200);
    expect(body).toMatchObject({ user: { id: ANN, name: DELETED_NAME, deletedAt: expect.any(String), bankAccount: "", promptPay: "", lineLinkedAt: null } });
    const alive = await call(GET as never, "GET", admin, String(bob));
    expect(alive.body).toMatchObject({ user: { deletedAt: null } });
  });

  it("the detail page knows one's own account by an id in capitals", async () => {
    const { body } = await call(GET as never, "GET", admin, String(admin).toUpperCase());
    expect(body).toMatchObject({ user: { id: String(admin), isSelf: true } });
  });

  it("a deleted account has no data export; the export of another user on the same bill shows the new name", async () => {
    await remove();
    const refused = await call(exportUser as never, "GET", admin, ANN);
    expect([refused.status, refused.body.error]).toEqual([409, "บัญชีนี้ถูกลบแล้ว"]);
    const { status, body } = await call(exportUser as never, "GET", admin, String(bob));
    expect(status).toBe(200);
    const file = body as unknown as { billsCreated: Array<{ participants: Row[] }>; billsJoined: Row[]; friends: Row[] };
    expect(file.billsCreated[0].participants.map((p) => p.name)).toEqual(["Bob", DELETED_NAME]);
    expect(file.billsJoined).toMatchObject([{ title: "Trip", createdBy: DELETED_NAME }]);
    expect(file.friends).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("deleted.invalid");
  });
});

describe("requests that were under way when the account was deleted", () => {
  const asAnn = () => getServerSession.mockResolvedValueOnce({ user: { id: ANN, email: ANN_EMAIL, name: "Ann", role: "user" } });
  const asBob = () => getServerSession.mockResolvedValueOnce({ user: { id: String(bob), email: "bob@example.com", name: "Bob", role: "user" } });
  const newBill = {
    title: "Late", splitType: "equal", totalPrice: 90, items: [{ items: "Rice", qty: 1, unit_price: 90, price: 90 }],
    participants: [{ kind: "user", userId: ANN, name: "Ann", amount: 0 }, { kind: "user", userId: String(bob), name: "Bob", amount: 0 }],
  };
  const withBody = (json: () => Promise<unknown>) => Object.assign(new NextRequest("http://localhost/api", { method: "POST", body: "{}" }), { json });
  type AnyFn = (...args: never[]) => unknown;
  /** Runs `first` before the next call of a method goes on. */
  const before = (target: object, method: string, first: () => Promise<unknown>) => {
    const holder = target as Record<string, AnyFn>;
    const original = holder[method];
    vi.spyOn(holder, method).mockImplementationOnce(async function (this: unknown, ...args: never[]) {
      await first();
      return original.apply(this ?? target, args);
    } as AnyFn);
  };
  /** Nothing of the person is stored but the text of notices. */
  const noTrace = async () => {
    const text = JSON.stringify({ ...(await stored()), notifications: [] });
    expect(text).not.toContain('"Ann"');
    expect(text).not.toContain(ANN_EMAIL);
    expect(await Bill.countDocuments({ createdBy: ann, title: "Late" })).toBe(0);
  };
  const removed = async () => expect((await remove(ANN, ANN_EMAIL, boss)).status).toBe(200);

  it.each([["a draft", createDraft], ["a bill", createBill]] as const)("%s whose body arrives after the deletion is not made", async (_name, route) => {
    asAnn();
    const res = await route(withBody(async () => (await removed(), newBill)));
    expect(res.status).toBeGreaterThanOrEqual(400);
    await noTrace();
  });

  it.each([["a draft", createDraft], ["a bill", createBill]] as const)("%s stored after its last check is taken back", async (_name, route) => {
    asAnn();
    before(Bill, "create", removed);
    expect((await route(withBody(async () => newBill))).status).toBe(404);
    await noTrace();
    expect(await table("notifications").countDocuments({ billId: { $exists: true } })).toBe(0);
  });

  it.each([["a draft", createDraft], ["a bill", createBill]] as const)("%s another person was storing with the deleted one on it is taken back", async (_name, route) => {
    asBob();
    before(Bill, "create", removed);
    const res = await route(withBody(async () => newBill));
    expect([res.status, typeof (await res.json()).error]).toEqual([400, "string"]);
    expect(await Bill.countDocuments({ createdBy: bob, title: "Late" })).toBe(0);
    await noTrace();
  });

  it.each([["a draft", createDraft], ["a bill", createBill]] as const)("%s that is stored stays when the check after it fails", async (_name, route) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    asBob();
    const create = Bill.create.bind(Bill) as unknown as AnyFn;
    vi.spyOn(Bill, "create").mockImplementationOnce((async (...args: never[]) => {
      const made = await create(...args);
      vi.spyOn(User, "exists").mockImplementationOnce((() => Promise.reject(new Error("database away"))) as never);
      return made;
    }) as never);
    expect((await route(withBody(async () => newBill))).status).toBe(201);
    expect(await Bill.countDocuments({ createdBy: bob, title: "Late" })).toBe(1);
    expect(await AuditLog.countDocuments({ action: "BILL_CREATED" })).toBe(1);
  });

  it.each([["saved", saveDraft], ["opened", publishDraft]] as const)("a draft being %s does not come back", async (_name, route) => {
    const draft = oid(0xda);
    await Bill.collection.insertOne({ ...bill(draft, "Late", ann, [participant(ann, "Ann"), participant(bob, "Bob")]), stage: "draft" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    asAnn();
    before(Bill.prototype, "save", removed);
    expect((await route(withBody(async () => newBill), { params: Promise.resolve({ billId: String(draft) }) })).status).toBeGreaterThanOrEqual(400);
    await noTrace();
  });

  it("a sign-in held at the password check leaves no email", async () => {
    before(bcrypt, "compare", removed);
    await signIn(ANN_EMAIL, PASSWORD).catch(() => undefined);
    await noTrace();
    expect(await AuditLog.findOne({ action: "LOGIN" }).sort({ _id: -1 }).lean()).toMatchObject({ actorId: ANN, actorEmail: null, ip: null, userAgent: null });
  });

  it("an audit row written at the very moment of the deletion leaves no email", async () => {
    before(AuditLog, "create", removed);
    await signIn(ANN_EMAIL, PASSWORD).catch(() => undefined);
    await noTrace();
  });

  it("a wrong password held at the check leaves no email", async () => {
    before(bcrypt, "compare", removed);
    await signIn(ANN_EMAIL, "wrong pass 9");
    await noTrace();
  });

  it("a reset link whose mail is slow leaves no name", async () => {
    sendMail.mockImplementationOnce(async () => (await removed(), { delivered: true }));
    await patch(ANN, { action: "send-reset-link" });
    await noTrace();
    // The Admin who acted stays on the row.
    expect(await AuditLog.findOne({ action: "ADMIN_RESET_LINK_SENT" }).lean()).toMatchObject({ actorEmail: "admin@example.com", targetId: ANN });
  });

  it.each([{ action: "revoke-sessions" }, { action: "restore" }])("$action whose row is written after the deletion leaves no name", async (body) => {
    await users().updateOne({ _id: ann }, { $set: { disabledAt: new Date("2026-06-01") } });
    before(AuditLog, "create", removed);
    await patch(ANN, body);
    await noTrace();
  });

  it("the row of a living account keeps its email and name", async () => {
    await signIn(ANN_EMAIL, PASSWORD);
    await patch(ANN, { action: "revoke-sessions" });
    expect(await AuditLog.findOne({ action: "LOGIN" }).sort({ _id: -1 }).lean()).toMatchObject({ actorEmail: ANN_EMAIL });
    expect(await AuditLog.findOne({ action: "ADMIN_SESSIONS_REVOKED" }).lean()).toMatchObject({ meta: { name: "Ann" } });
  });

  it.each([ANN_EMAIL, "anything", null])("a second DELETE (email %j) cleans what is left, answers 409 and writes no second row", async (typed) => {
    await remove();
    await Bill.collection.insertOne({ ...bill(oid(0xdb), "Late", ann, [participant(ann, "Ann")]), stage: "draft" });
    await Bill.collection.updateOne({ _id: dinner }, { $set: { "participants.1.name": "Ann" } });
    await table("friendrelations").insertOne({ pairKey: "9", requesterId: ann, addresseeId: bob, status: "pending" });
    await table("auditlogs").insertOne({ actorId: ANN, actorEmail: ANN_EMAIL, action: "BILL_CREATED", targetType: "bill", targetId: "x", ip: "203.0.113.9", meta: {}, createdAt: new Date() });
    const { status, body } = await remove(ANN, typed);
    expect([status, body.error]).toEqual([409, "บัญชีนี้ถูกลบแล้ว"]);
    await noTrace();
    expect(await table("friendrelations").countDocuments({ requesterId: ann })).toBe(0);
    expect(await deletionRows()).toHaveLength(1);
  });

  it("a payment row about the person, written after the deletion, does not name them", async () => {
    await Bill.collection.updateOne({ _id: dinner }, { $set: { "participants.1.paymentStatus": "unpaid" } });
    asBob();
    before(AuditLog, "create", removed);
    const req = new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ userId: ANN, paymentStatus: "paid" }) });
    expect((await markPaid(req, { params: Promise.resolve({ billId: String(dinner) }) })).status).toBe(200);
    await noTrace();
    expect((await AuditLog.findOne({ action: "PAYMENT_MARKED_PAID" }).lean())?.meta).toEqual({ amount: 100, byHand: true });
  });

  it("a second DELETE that cannot clean says why, and still writes no second row", async () => {
    await remove();
    await Bill.collection.insertOne(bill(oid(0xdc), "Late", ann, [participant(ann, "Ann"), participant(bob, "Bob", "unpaid")]));
    const { status, body } = await remove();
    expect([status, body.bills]).toEqual([409, [{ id: String(oid(0xdc)), title: "Late" }]]);
    expect(body.error).toMatch("บัญชีนี้ถูกลบแล้ว");
    expect(body.error).toMatch("ค้าง");
    expect(await deletionRows()).toHaveLength(1);
  });

  it("someone's edit that began before the account was closed cannot write the name after it", async () => {
    // An earlier, refused deletion had replaced the name already, so this one finds nothing to change on the bill.
    await Bill.collection.updateOne({ _id: dinner }, { $set: { "participants.1.name": DELETED_NAME, "participants.1.slipInfo": null } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    asBob();
    before(Bill.prototype, "save", removed);
    const people = [{ userId: String(bob), name: "Bob", amount: 150 }, { userId: ANN, name: "Ann", amount: 150 }];
    await Bill.collection.updateOne({ _id: dinner }, { $set: { "participants.0.amount": 150, "participants.1.amount": 150 } });
    const res = await editBill(new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ participants: people }) }), { params: Promise.resolve({ billId: String(dinner) }) });
    // The save lost to the deletion, and the edit was worked out again on what is stored now.
    expect(res.status).toBe(200);
    expect((await Bill.findById(dinner).lean())?.participants.map((p) => p.name)).toEqual(["Bob", DELETED_NAME]);
    await noTrace();
  });
});

describe("set-role and suspend", () => {
  it.each([{ action: "set-role", role: "admin" }, { action: "suspend" }])("$action that finds the account deleted at its write: 409, no audit row", async (body) => {
    await Bill.collection.deleteMany({});
    await table("friendrelations").deleteMany({});
    const update = User.updateOne.bind(User);
    vi.spyOn(User, "updateOne").mockImplementationOnce(((...args: Parameters<typeof update>) =>
      users().updateOne({ _id: ann }, { $set: { deletedAt: new Date() } }).then(() => update(...args))) as never);
    const count = await AuditLog.countDocuments();
    expect(await patch(ANN, body)).toEqual({ status: 409, body: { ok: false, error: "บัญชีนี้ถูกลบแล้ว" } });
    expect(await AuditLog.countDocuments()).toBe(count);
  });
});
