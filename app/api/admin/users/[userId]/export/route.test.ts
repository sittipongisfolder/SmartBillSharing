import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// Only the session layer is mocked; the route, mongoose and the database are real.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import AdminGuard from "@/models/adminGuard";
import AuditLog from "@/models/auditLog";
import Bill from "@/models/bill";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import type { UserExport } from "@/lib/userExport";
import { GET } from "@/app/api/admin/users/[userId]/export/route";

const NO_ADMIN_LEFT = "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน";
const ADMIN_ONLY = "สำหรับผู้ดูแลระบบเท่านั้น";

const oid = () => new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db!;
const at = (day: number) => new Date(Date.UTC(2026, 10, day, 3, 0, 0));

const ADMIN = oid();
const ANN = oid();
const BOB = oid();
const EVE = oid();
const adminSession = { user: { id: String(ADMIN), email: "boss-LEAK@example.com", role: "admin" } };

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
afterEach(() => vi.restoreAllMocks());

const account = (_id: mongoose.Types.ObjectId, name: string, extra: object = {}) => ({
  _id,
  name,
  email: `${name.toLowerCase()}@example.com`,
  password: "LEAK-hash",
  ...extra,
});

beforeEach(async () => {
  await clearTestMongo();
  getServerSession.mockReset();
  await db().collection("users").insertMany([
    account(ADMIN, "Boss", { email: "boss-leak@example.com", role: "admin", disabledAt: null }),
    account(ANN, "Ann", {
      role: "user",
      disabledAt: null,
      bank: "KBANK",
      bankAccountNumber: "1234567890",
      bankAccountName: "Ann Jaidee",
      promptPayPhone: "0812345678",
      line: { userId: "LEAK-line-id", linkedAt: at(1) },
      resetPasswordToken: "LEAK-reset-token",
      resetPasswordExpiresAt: new Date("2001-01-01T00:00:00.000Z"),
      passwordChangeKeyHash: "LEAK-change-key",
      sessionsRevokedAt: new Date("2002-02-02T00:00:00.000Z"),
      passwordChangedAt: at(2),
    }),
    account(BOB, "Bob", { email: "bob-leak@example.com", bankAccountNumber: "9999999999", promptPayPhone: "0899999999", role: "user" }),
    // The oldest account shape: no role field.
    account(EVE, "Eve-LEAK", { email: "eve-leak@example.com", bankAccountNumber: "8888888888" }),
  ]);
});

async function call(session: unknown, userId: string) {
  getServerSession.mockResolvedValueOnce(session);
  const res = await GET(new Request(`http://localhost/api/admin/users/${userId}/export`), { params: Promise.resolve({ userId }) });
  const text = await res.text();
  return { res, text, status: res.status, body: JSON.parse(text) as UserExport & { ok?: boolean; error?: string } };
}

const exportAnn = () => call(adminSession, String(ANN));

/** Every stored document, to show that a refused call wrote nothing. */
async function everything() {
  const collections = (await db().collections()).sort((a, b) => a.collectionName.localeCompare(b.collectionName));
  const found = await Promise.all(collections.map(async (c) => [c.collectionName, await c.find().toArray()] as const));
  return found.filter(([, docs]) => docs.length > 0);
}

/** A life in the app for Ann, with a "LEAK" mark on everything that is not hers to receive. */
async function seedAnnsData() {
  const owned = oid();
  const draft = oid();
  const joined = oid();
  await db().collection("notificationsettings").insertOne({ userId: ANN, enabledTypes: ["BILL_CLOSED"], dailySummaryEnabled: true, dailySummaryHour: 16 });
  await db().collection("linelinkcodes").insertOne({ userId: ANN, codeHash: "LEAK-code-hash", expiresAt: at(9) });
  await db().collection("friendrelations").insertMany([
    { pairKey: "a", requesterId: ANN, addresseeId: BOB, status: "accepted", createdAt: at(1), respondedAt: at(2) },
    { pairKey: "b", requesterId: BOB, addresseeId: EVE, status: "accepted", createdAt: at(1) },
  ]);
  await db().collection("bills").insertMany([
    {
      _id: owned,
      title: "Ann's dinner",
      description: "Friday",
      totalPrice: 200,
      splitType: "equal",
      createdBy: ANN,
      createdAt: at(3),
      stage: "active",
      billStatus: "paid",
      items: [{ items: "Rice", qty: 2, unitPrice: 100, price: 200, splitMode: "equal" }],
      participants: [
        { userId: ANN, name: "Ann", amount: 100, paymentStatus: "paid" },
        { userId: BOB, name: "Bob", amount: 100, paymentStatus: "paid", slipInfo: { reference: "LEAK-bobs-ref", imageUrl: "https://res.cloudinary.com/x/LEAK-bobs-slip.jpg" } },
      ],
    },
    { _id: draft, title: "Ann's draft", totalPrice: 10, createdBy: ANN, createdAt: at(4), stage: "draft", items: [], participants: [] },
    {
      _id: joined,
      title: "Bob's trip",
      description: "LEAK-description",
      receiptImageUrl: "https://res.cloudinary.com/x/LEAK-receipt.jpg",
      totalPrice: 900,
      createdBy: BOB,
      createdAt: at(5),
      items: [{ items: "LEAK-item", price: 900 }],
      participants: [
        { userId: BOB, name: "Bob", amount: 555.55, paymentStatus: "paid" },
        { userId: EVE, name: "Eve-LEAK", amount: 111.11, paymentStatus: "unpaid" },
        { userId: ANN, name: "Ann", amount: 233.34, paymentStatus: "paid", paidAt: at(6), slipInfo: { reference: "ANN-REF", imageUrl: "https://res.cloudinary.com/x/anns-slip.jpg", publicId: "LEAK-public-id", checkedAt: at(6) } },
      ],
    },
    { title: "LEAK-draft of Bob", totalPrice: 5, createdBy: BOB, stage: "draft", items: [], participants: [{ userId: ANN, name: "Ann", amount: 5 }] },
    { title: "LEAK-bill Ann is not on", totalPrice: 5, createdBy: BOB, items: [], participants: [{ userId: EVE, name: "Eve-LEAK", amount: 5 }] },
  ]);
  await db().collection("notifications").insertMany([
    { userId: ANN, type: "BILL_UPDATED", title: "Edited", message: "bob-leak@example.com แก้ไขบิล", billId: owned, isRead: true, createdAt: at(4) },
    { userId: BOB, type: "BILL_CLOSED", title: "LEAK-notice", message: "LEAK", createdAt: at(4) },
  ]);
  await db().collection("auditlogs").insertMany([
    { action: "LOGIN", actorId: String(ANN), actorEmail: "ann@example.com", targetType: "user", targetId: String(ANN), ip: "10.0.0.1", meta: {}, createdAt: at(1) },
    { action: "ADMIN_USER_RESTORED", actorId: String(ADMIN), actorEmail: "boss-leak@example.com", targetType: "user", targetId: String(ANN), ip: "LEAK-ip", userAgent: "LEAK-browser", meta: { name: "Ann" }, createdAt: at(8) },
    { action: "PAYMENT_MARKED_PAID", actorId: String(ANN), actorEmail: "ann@example.com", targetType: "bill", targetId: String(owned), meta: { participant: "Bob", amount: 100, byHand: true }, createdAt: at(4) },
    { action: "LEAK-row", actorId: String(BOB), actorEmail: "bob-leak@example.com", targetType: "user", targetId: String(BOB), meta: {}, createdAt: at(9) },
  ]);
  return { owned, draft, joined };
}

describe("GET /api/admin/users/[userId]/export: the file", () => {
  it("is a JSON download that no cache keeps", async () => {
    const { res, status } = await exportAnn();
    expect(status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(
      new RegExp(`^attachment; filename="smartbill-user-${ANN}-\\d{4}-\\d{2}-\\d{2}\\.json"$`),
    );
  });

  it("is sent as a stream, without indentation", async () => {
    // Vercel refuses a non-streamed answer above 4.5 MB.
    const stream = vi.spyOn(Blob.prototype, "stream");
    const { text } = await exportAnn();
    expect(stream).toHaveBeenCalled();
    expect(text).toBe(JSON.stringify(JSON.parse(text)));
  });

  it("loads the rows and writes the audit row after the last-admin lock is released", async () => {
    const held: Promise<number>[] = [];
    const look = () => held.push(AdminGuard.countDocuments().then((n) => n));
    const find = Bill.find.bind(Bill);
    const create = AuditLog.create.bind(AuditLog);
    vi.spyOn(Bill, "find").mockImplementation(((...args: Parameters<typeof find>) => (look(), find(...args))) as typeof Bill.find);
    vi.spyOn(AuditLog, "create").mockImplementation((async (...args: Parameters<typeof create>) => (look(), create(...args))) as typeof AuditLog.create);
    expect((await exportAnn()).status).toBe(200);
    // Both bill lists and the audit row.
    expect(await Promise.all(held)).toEqual([0, 0, 0]);
  });

  it("holds the account, friends, bills created and joined, own slips, notices and audit rows", async () => {
    const { owned, draft, joined } = await seedAnnsData();
    const { body } = await exportAnn();

    expect(body.account).toMatchObject({
      id: String(ANN),
      email: "ann@example.com",
      bankAccountNumber: "1234567890",
      bankAccountName: "Ann Jaidee",
      promptPayPhone: "0812345678",
      line: { linked: true },
      notificationSettings: { dailySummary: true, dailySummaryHour: 16, enabledTypes: ["BILL_CLOSED"] },
    });
    expect(body.friends).toEqual([{ name: "Bob", status: "accepted", requestedAt: at(1).toISOString(), respondedAt: at(2).toISOString() }]);
    // Newest first, the draft too.
    expect(body.billsCreated.map((b) => [b.id, b.stage])).toEqual([
      [String(draft), "draft"],
      [String(owned), "active"],
    ]);
    expect(body.billsCreated[1].participants.map((p) => [p.name, p.share, p.status])).toEqual([
      ["Ann", 100, "paid"],
      ["Bob", 100, "paid"],
    ]);
    expect(body.billsJoined).toEqual([
      {
        id: String(joined),
        title: "Bob's trip",
        total: 900,
        createdBy: "Bob",
        createdAt: at(5).toISOString(),
        publishedAt: null,
        tripId: null,
        share: 233.34,
        status: "paid",
        paidAt: at(6).toISOString(),
        slip: { reference: "ANN-REF", checkedAt: at(6).toISOString(), imageUrl: "https://res.cloudinary.com/x/anns-slip.jpg" },
      },
    ]);
    expect(body.notices.map((n) => n.title)).toEqual(["Edited"]);
    expect(body.auditRows.map((r) => [r.action, r.actorEmail])).toEqual([
      ["ADMIN_USER_RESTORED", "administrator"],
      ["PAYMENT_MARKED_PAID", "ann@example.com"],
      ["LOGIN", "ann@example.com"],
    ]);
  });

  it("holds the person's own shops and nobody else's", async () => {
    await db().collection("lunchplaces").insertMany([
      { ownerId: ANN, name: "ครัวหลังออฟฟิศ", mapUrl: "https://maps.app.goo.gl/abc", createdAt: at(3) },
      { ownerId: BOB, name: "Shop-LEAK", mapUrl: "", createdAt: at(4) },
    ]);
    const { body, text } = await exportAnn();
    expect((body as unknown as { ownShops: unknown[] }).ownShops).toEqual([{ name: "ครัวหลังออฟฟิศ", mapUrl: "https://maps.app.goo.gl/abc", createdAt: at(3).toISOString() }]);
    expect(text).not.toContain("Shop-LEAK");
  });

  it("holds no secret of the account and nothing that belongs to anyone else", async () => {
    await seedAnnsData();
    const { text } = await exportAnn();
    expect(text).toContain("ANN-REF"); // the seeded data did reach the file
    expect(text.toLowerCase()).not.toContain("leak");
    // Bob's and Eve's bank details, their shares on Bob's bill, and the session and token times.
    for (const value of ["9999999999", "0899999999", "8888888888", "555.55", "111.11", "2001-01-01", "2002-02-02"]) {
      expect(text).not.toContain(value);
    }
  });

  it("cuts the audit rows at 5,000, the newest kept", async () => {
    const rows = Array.from({ length: 5_001 }, (_, i) => ({
      action: "LOGIN",
      actorId: String(ANN),
      targetType: "user",
      targetId: String(ANN),
      meta: {},
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000),
    }));
    await db().collection("auditlogs").insertMany(rows);
    const { body } = await exportAnn();
    expect(body.auditRows).toHaveLength(5_000);
    expect(body.auditRows[0].createdAt).toBe(rows[5_000].createdAt.toISOString());
    expect(body.auditRows[4_999].createdAt).toBe(rows[1].createdAt.toISOString());
  });

  it("works for a suspended account, and for another Admin while a second one is active", async () => {
    await db().collection("users").updateOne({ _id: ANN }, { $set: { disabledAt: at(1) } });
    expect((await exportAnn()).body.account.suspendedAt).toBe(at(1).toISOString());
    await db().collection("users").updateOne({ _id: BOB }, { $set: { role: "admin" } });
    const bob = await call(adminSession, String(BOB));
    expect(bob.status).toBe(200);
    expect(bob.body.account.role).toBe("admin");
  });
});

describe("GET /api/admin/users/[userId]/export: the audit trail", () => {
  it("adds one row with counts and no personal field", async () => {
    await seedAnnsData();
    const before = await AuditLog.countDocuments();
    expect((await exportAnn()).status).toBe(200);
    expect(await AuditLog.countDocuments()).toBe(before + 1);

    const row = await AuditLog.findOne({ action: "ADMIN_USER_EXPORTED" }).lean();
    expect(row).toMatchObject({ actorId: String(ADMIN), targetType: "user", targetId: String(ANN) });
    expect(row?.meta).toEqual({ friends: 1, billsCreated: 2, billsJoined: 1, slips: 1, notices: 1, auditRows: 3 });
  });

  it("hands out no file when that row cannot be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(AuditLog, "create").mockRejectedValueOnce(new Error("disk full"));
    const { status, text } = await exportAnn();
    expect(status).toBe(500);
    expect(text).not.toContain("1234567890");
    expect(JSON.parse(text)).toMatchObject({ ok: false, error: expect.any(String) });
  });
});

// Each of these calls would hand out a file and write an audit row if its guard were gone.
describe("GET /api/admin/users/[userId]/export: refusals write nothing", () => {
  async function expectRefused(session: unknown, userId: string, status: number, error?: string) {
    const before = await everything();
    const res = await call(session, userId);
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ ok: false, error: error ?? expect.any(String) });
    expect(await everything()).toEqual(before);
  }

  /** A second Admin, so that only the rule under test can refuse. */
  const secondAdmin = () => db().collection("users").updateOne({ _id: BOB }, { $set: { role: "admin", disabledAt: null } });

  it("the Admin's own account: 409", async () => {
    await secondAdmin();
    await expectRefused(adminSession, String(ADMIN), 409);
  });

  it("the Admin's own account with its id in capitals: 409", async () => {
    await secondAdmin();
    await expectRefused(adminSession, String(ADMIN).toUpperCase(), 409);
  });

  it("the last active admin: 409", async () => {
    // Bob was suspended after his request passed the session check.
    await db().collection("users").updateOne({ _id: BOB }, { $set: { role: "admin", disabledAt: at(1) } });
    await expectRefused({ user: { id: String(BOB), role: "admin" } }, String(ADMIN), 409, NO_ADMIN_LEFT);
  });

  it("an acting Admin demoted while the request waits for the lock: 403", async () => {
    await AdminGuard.init();
    await AdminGuard.create({ key: "last-admin", owner: "another request", expiresAt: new Date(Date.now() + 500) });
    await secondAdmin();
    const pending = call({ user: { id: String(BOB), role: "admin" } }, String(ANN));
    await new Promise((r) => setTimeout(r, 150));
    await db().collection("users").updateOne({ _id: BOB }, { $set: { role: "user" } });
    const res = await pending;
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ ok: false, error: ADMIN_ONLY });
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it("a signed-in User: 403, for their own data too", async () => {
    const eve = { user: { id: String(EVE), role: "user" } };
    await expectRefused(eve, String(ANN), 403, ADMIN_ONLY);
    await expectRefused(eve, String(EVE), 403, ADMIN_ONLY);
  });

  it("no session: 401", async () => {
    await expectRefused(null, String(ANN), 401);
  });

  it("an unknown id and a text that is no id: 404", async () => {
    await expectRefused(adminSession, String(oid()), 404);
    await expectRefused(adminSession, "ann@example.com", 404);
  });
});
