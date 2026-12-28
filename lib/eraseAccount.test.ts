import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// Only the Cloudinary client is a mock: no picture leaves the machine, and
// lib/cloudinary.ts itself runs. Mongoose and the database are real.
const { destroy } = vi.hoisted(() => {
  process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
  return { destroy: vi.fn() };
});
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy } } }));

import AuditLog from "@/models/auditLog";
import Bill from "@/models/bill";
import FriendRelation from "@/models/friendRelation";
import Invite from "@/models/invite";
import LineLinkCode from "@/models/lineLinkCode";
import Notification from "@/models/notification";
import NotificationSettings from "@/models/notificationSettings";
import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { ERASE_MAP, eraseAccount, type EraseRefusal as EraseReason } from "@/lib/eraseAccount";

const DELETED = "ผู้ใช้ที่ถูกลบ";

type Row = Record<string, unknown>;
type BillRow = Row & { _id: mongoose.Types.ObjectId; title: string; participants: Row[] };

const oid = (n: number) => new mongoose.Types.ObjectId(n.toString(16).padStart(24, "a"));
const day = (n: number) => new Date(Date.UTC(2026, 10, n, 9, 30));

const ann = oid(1);
const bob = oid(2);
const cat = oid(3);
const admin = oid(4);
const gig = oid(5);
const ANN = String(ann);

/** The address Cloudinary answers for an upload with this public id. */
const urlOf = (id: string) => `https://res.cloudinary.com/test-cloud/image/upload/v1700000000/${id}.jpg`;

const slip = (id: string, reference: string, more: Row = {}): Row => ({
  imageUrl: urlOf(id),
  publicId: id,
  provider: "slipok",
  reference,
  checkedAt: day(3),
  verified: true,
  ...more,
});

const user = (id: mongoose.Types.ObjectId, name: string, amount: number, status: string, more: Row = {}): Row => ({
  _id: oid(0x100 + Number(`0x${String(id).slice(-2)}`)),
  kind: "user",
  userId: id,
  name,
  amount,
  paymentStatus: status,
  ...(status === "paid" ? { paidAt: day(4) } : {}),
  ...more,
});
const guest = (name: string, amount: number, status: string, more: Row = {}): Row => ({
  _id: oid(0x200),
  kind: "guest",
  guestId: gig,
  name,
  amount,
  paymentStatus: status,
  joinedAt: day(1),
  ...(status === "paid" ? { paidAt: day(4) } : {}),
  ...more,
});

function bill(n: number, title: string, createdBy: mongoose.Types.ObjectId, participants: Row[], more: Row = {}): BillRow {
  return {
    _id: oid(0x1000 + n),
    title,
    description: `note of ${title}`,
    items: [
      { _id: oid(0x2000 + n), items: "Taxi", qty: 1, unitPrice: 300, price: 300, splitMode: "equal", assignedParticipantIds: [oid(0x101)] },
    ],
    totalPrice: 300,
    splitType: "equal",
    participants,
    createdBy,
    createdAt: day(n),
    stage: "active",
    publishedAt: day(n),
    billStatus: "paid",
    __v: 0,
    ...more,
  };
}

// ----- the bills every test starts from -----

/** Ann's bill, all paid. Bob and a guest sent slips to it. */
const trip = () =>
  bill(1, "Trip", ann, [
    user(ann, "Ann", 100, "paid"),
    user(bob, "Bob", 100, "paid", { slipInfo: slip("smartbill/slips/trip-bob", "REF-BOB") }),
    guest("Gig", 100, "paid", { slipInfo: slip("smartbill/slips/trip-gig", "REF-GIG") }),
  ], { receiptImageUrl: urlOf("smart-bill/receipts/r1"), receiptImagePublicId: "smart-bill/receipts/r1" });

/**
 * The oldest shape, as commit 15e4a81 wrote it: no stage, participants without
 * _id or kind, a slip of empty texts on every row, no receipt fields, and Bob's
 * slip as the PATCH in app/api/bills/[billId]/participants/route.ts wrote it,
 * with no publicId. His status is "pending", which that commit's writers no
 * longer wrote (models/bill.ts: older rows hold it) and which reads as paid.
 */
const old = (): BillRow => ({
  _id: oid(0x1002),
  title: "Old lunch",
  items: [{ items: "Rice", price: 80 }],
  totalPrice: 80,
  splitType: "equal",
  participants: [
    { userId: ann, name: "Ann", amount: 40, paymentStatus: "paid", slipInfo: { imageUrl: "", provider: "", reference: "", verified: false } },
    {
      userId: bob,
      name: "Bob",
      amount: 40,
      paymentStatus: "pending",
      slipInfo: { imageUrl: urlOf("smartbill/slips/old-bob"), provider: "slipok", reference: "REF-OLD", checkedAt: day(2), verified: true },
      paidAt: day(2),
    },
  ],
  description: "",
  createdBy: ann,
  createdAt: day(2),
  billStatus: "paid",
  __v: 0,
});

/** Bob's bill: Ann has paid with a slip, Cat still owes, and a guest typed "Ann" as their own name. */
const dinner = () =>
  bill(3, "Dinner", bob, [
    user(bob, "Bob", 75, "paid"),
    user(ann, "Ann", 75, "paid", { slipInfo: slip("smartbill/slips/dinner-ann", "REF-ANN") }),
    user(cat, "Cat", 75, "unpaid", { slipInfo: slip("smartbill/slips/dinner-cat", "REF-CAT", { verified: false }) }),
    guest("Ann", 75, "paid"),
  ], { billStatus: "pending", receiptImageUrl: urlOf("smart-bill/receipts/dinner"), receiptImagePublicId: "smart-bill/receipts/dinner" });

/** Bob's bill: Ann's share is 0, never marked paid. She owes nothing. */
const coffee = () => bill(4, "Coffee", bob, [user(bob, "Bob", 300, "paid"), user(ann, "Ann", 0, "unpaid")]);

/** Ann's draft. A slip on a draft could be sent before 1f8e387 refused it. */
const draft = () =>
  bill(5, "Ann's draft", ann, [
    user(ann, "Ann", 150, "unpaid"),
    user(bob, "Bob", 150, "unpaid", { slipInfo: slip("smartbill/slips/draft-bob", "REF-DRAFT", { verified: false }) }),
  ], { stage: "draft", billStatus: "unpaid", publishedAt: undefined, draftExpiresAt: new Date("2099-01-01"), receiptImageUrl: urlOf("smart-bill/receipts/draft"), receiptImagePublicId: "smart-bill/receipts/draft" });

/** Bob's draft with Ann on it: nobody owes on a draft. */
const bobDraft = () =>
  bill(6, "Bob's draft", bob, [user(bob, "Bob", 150, "unpaid"), user(ann, "Ann", 150, "unpaid")], {
    stage: "draft", billStatus: "unpaid", publishedAt: undefined, draftExpiresAt: new Date("2099-01-01"),
  });

/** Nothing to do with Ann. */
const stranger = () =>
  bill(7, "Stranger", bob, [
    user(bob, "Bob", 150, "paid"),
    user(cat, "Cat", 150, "paid", { slipInfo: slip("smartbill/slips/stranger-cat", "REF-X") }),
  ], { receiptImageUrl: urlOf("smart-bill/receipts/stranger"), receiptImagePublicId: "smart-bill/receipts/stranger" });

/**
 * A second bill of Ann's showing Trip's receipt: the create pages kept it in
 * localStorage and could save it on a second bill (fixed in 0f4a754).
 */
const again = () =>
  bill(9, "Trip again", ann, [user(ann, "Ann", 300, "paid")], {
    receiptImageUrl: urlOf("smart-bill/receipts/r1"),
    receiptImagePublicId: "smart-bill/receipts/r1",
  });

const allBills = () => [trip(), old(), dinner(), coffee(), draft(), bobDraft(), stranger(), again()];

/** Ann's pictures: receipts and slips on her bills, and her own slips. Each once. */
const ANN_PICTURES = [
  "smart-bill/receipts/draft",
  "smart-bill/receipts/r1",
  "smartbill/slips/dinner-ann",
  "smartbill/slips/draft-bob",
  "smartbill/slips/old-bob",
  "smartbill/slips/trip-bob",
  "smartbill/slips/trip-gig",
];

// ----- the audit rows every test starts from -----

const audit = (n: number, row: Row): Row => ({
  _id: oid(0x3000 + n),
  actorEmail: null,
  ip: "203.0.113.9",
  userAgent: "Browser/1",
  meta: {},
  createdAt: day(n),
  __v: 0,
  ...row,
});
const aboutAnn = { targetType: "user", targetId: ANN };
const byAnn = { actorId: ANN, actorEmail: "ann@example.com" };
const byAdmin = { actorId: String(admin), actorEmail: "admin@example.com" };
const nobody = { actorEmail: null, ip: null, userAgent: null };

/** [a stored row, the fields it must hold after Ann is erased (none: untouched)] */
const auditCases = (): Array<[string, Row, Row | null]> => [
  ["her sign-in", audit(1, { ...byAnn, action: "LOGIN", ...aboutAnn }), nobody],
  [
    "a bill she made",
    audit(2, { ...byAnn, action: "BILL_CREATED", targetType: "bill", targetId: "b1", meta: { title: "Trip", total: 300 } }),
    nobody,
  ],
  [
    "an Admin suspending her",
    audit(3, { ...byAdmin, action: "ADMIN_USER_SUSPENDED", ...aboutAnn, meta: { name: "Ann", reason: "asked by phone" } }),
    { meta: {} },
  ],
  [
    "a wrong password for her account",
    audit(4, { actorId: "system", action: "LOGIN_FAILED", ...aboutAnn, meta: { email: "ann@example.com", reason: "wrong password" } }),
    { ...nobody, meta: {} },
  ],
  [
    "her own work as an Admin",
    audit(5, { ...byAnn, action: "ADMIN_ROLE_CHANGED", targetType: "user", targetId: String(bob), meta: { name: "Bob", from: "user", to: "admin" } }),
    { ...nobody, meta: { from: "user", to: "admin" } },
  ],
  ["a row of hers with no meta", audit(6, { ...byAnn, action: "LINE_LINKED", ...aboutAnn, meta: undefined }), nobody],
  ["a row of hers with an empty meta", audit(7, { ...byAnn, action: "LOGIN", ...aboutAnn, meta: null }), nobody],
  ["Bob's sign-in", audit(8, { actorId: String(bob), actorEmail: "bob@example.com", action: "LOGIN", targetType: "user", targetId: String(bob) }), null],
  ["an Admin suspending Bob", audit(9, { ...byAdmin, action: "ADMIN_USER_SUSPENDED", targetType: "user", targetId: String(bob), meta: { name: "Bob", reason: "spam" } }), null],
  ["a sign-in for no account", audit(10, { actorId: "system", action: "LOGIN_FAILED", targetType: "user", targetId: null, meta: { email: "a***@example.com", reason: "no account" } }), null],
  [
    "her marking someone else paid",
    audit(12, { ...byAnn, action: "PAYMENT_MARKED_PAID", targetType: "bill", targetId: String(trip()._id), meta: { participant: "Bob", amount: 100, byHand: true } }),
    { ...nobody, meta: { amount: 100, byHand: true } },
  ],
  [
    "Bob's slip check on her row of a bill she is on",
    audit(13, { actorId: String(bob), action: "SLIP_VERIFIED", targetType: "bill", targetId: String(coffee()._id), meta: { participant: "Ann", expected: 75 } }),
    { meta: { expected: 75 } },
  ],
  [
    "a slip check on Bob's row of the same bill",
    audit(14, { actorId: String(bob), action: "SLIP_VERIFIED", targetType: "bill", targetId: String(dinner()._id), meta: { participant: "Bob", expected: 75 } }),
    null,
  ],
  [
    "a payment by another Ann on a bill she is not on",
    audit(15, { actorId: String(bob), action: "PAYMENT_MARKED_PAID", targetType: "bill", targetId: String(stranger()._id), meta: { participant: "Ann", amount: 150 } }),
    null,
  ],
  [
    "an Admin's export filtered by her email",
    audit(16, { ...byAdmin, action: "ADMIN_AUDIT_EXPORTED", targetType: "system", targetId: null, meta: { rows: 2, filters: { actor: "ANN@Example.com", group: "account" } } }),
    { meta: { rows: 2, filters: { group: "account" } } },
  ],
  [
    "an Admin's export filtered by a longer address that ends like hers",
    audit(17, { ...byAdmin, action: "ADMIN_AUDIT_EXPORTED", targetType: "system", targetId: null, meta: { rows: 2, filters: { actor: "joann@example.com" } } }),
    null,
  ],
  [
    "a row of a bill where a guest has her name too: it cannot tell who is meant",
    audit(18, { actorId: String(bob), action: "PAYMENT_MARKED_PAID", targetType: "bill", targetId: String(dinner()._id), meta: { participant: "Ann", amount: 75 } }),
    null,
  ],
  [
    "a guest's own row with her name, on a bill she is on",
    audit(19, { actorId: `guest:${gig}`, action: "SLIP_VERIFIED", targetType: "bill", targetId: String(coffee()._id), meta: { participant: "Ann", expected: 75 } }),
    null,
  ],
  ...(
    [
      [20, "ann", true],
      [21, "Ann@Example", true],
      [22, "ann@", true],
      [23, "an", false],
      [24, "@example.com", false],
      [25, "nn@example.com", false],
    ] as const
  ).map(([n, actor, blanked]): [string, Row, Row | null] => [
    `an Admin's export filtered by "${actor}"`,
    audit(n, { ...byAdmin, action: "ADMIN_AUDIT_EXPORTED", targetType: "system", targetId: null, meta: { rows: 2, filters: { actor } } }),
    blanked ? { meta: { rows: 2, filters: {} } } : null,
  ]),
  ["a guest joining her bill", audit(11, { actorId: `guest:${gig}`, action: "GUEST_JOINED", targetType: "bill", targetId: "b1", meta: { name: "Gig" } }), null],
];

const without = (row: Row, ...keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));

async function seed(bills: BillRow[] = allBills()): Promise<void> {
  await clearTestMongo();
  const options = { ignoreUndefined: true };
  await Bill.collection.insertMany(bills, options);
  await AuditLog.collection.insertMany(auditCases().map(([, row]) => row), options);
  // The account in its oldest shape, and records an erasure leaves alone: what
  // a transfer paid, a notice of someone else.
  const db = mongoose.connection.db!;
  await db.collection("users").insertOne({ _id: ann, name: "Ann", email: "ann@example.com", role: "user" });
  await db.collection("slipreferences").insertOne({ _id: oid(0x4000), reference: "REF-ANN", billId: dinner()._id, participantKey: `user:${ANN}` });
  await db.collection("notifications").insertOne({ _id: oid(0x4001), userId: bob, title: "Trip", message: "paid" });
}

/** What differs between two erasures of the same data: the time, and the random password. */
const sameErasure = (row: Row): Row =>
  row.deletedAt ? { ...row, password: "random", ...Object.fromEntries(["updatedAt", "disabledAt", "sessionsRevokedAt", "deletedAt"].map((k) => [k, "now"])) } : row;

/** Everything stored, as the database holds it but for sameErasure. */
async function stored(): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {};
  const collections = await mongoose.connection.db!.collections();
  for (const c of collections.sort((x, y) => x.collectionName.localeCompare(y.collectionName))) {
    out[c.collectionName] = (await c.find({}).sort({ _id: 1 }).toArray()).map(sameErasure);
  }
  return out;
}
const storedBill = async (b: { _id: mongoose.Types.ObjectId }) =>
  (await Bill.collection.findOne({ _id: b._id })) as unknown as BillRow | null;

/** The version counts writes to a bill; it is compared only where it matters. */
const noVersion = (b: Row | null) => (b ? without(b, "__v") : b);

/** Sets "line.userId" as { line: { userId } }. */
function setAt(row: Row, path: string, value: unknown) {
  const keys = path.split(".");
  const last = keys.pop()!;
  let at = row;
  for (const key of keys) at = (at[key] ??= {}) as Row;
  at[last] = value;
}

/** Every picture a stored bill points at. */
async function picturesHeld(): Promise<string[]> {
  const text = JSON.stringify((await stored()).bills);
  return [...new Set([...text.matchAll(/v1700000000\/([^"]+)\.jpg/g)].map((m) => m[1]))].sort();
}

const destroyed = () => destroy.mock.calls.map(([id]) => id as string);
const removed = () => destroy.mockResolvedValue({ result: "ok" });

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  destroy.mockReset();
  removed();
  await seed();
});
afterEach(() => vi.restoreAllMocks());

describe("eraseAccount: what a run leaves", () => {
  it("destroys each of the person's pictures once, and nobody else's", async () => {
    expect(await eraseAccount(ANN)).toEqual({ ok: true, counts: { bills: 6, drafts: 1, pictures: 7 } });
    expect(destroyed().sort()).toEqual(ANN_PICTURES);
    expect(await picturesHeld()).toEqual(["smart-bill/receipts/dinner", "smart-bill/receipts/stranger", "smartbill/slips/dinner-cat", "smartbill/slips/stranger-cat"]);
  });

  it("keeps her published bill: her name replaced, all slip pictures and the receipt gone, the rest as it was", async () => {
    await eraseAccount(ANN);
    const [annRow, bobRow, gigRow] = trip().participants;
    expect(noVersion(await storedBill(trip()))).toEqual({
      ...without(trip(), "__v", "receiptImagePublicId"),
      receiptImageUrl: "",
      participants: [
        { ...annRow, name: DELETED },
        { ...bobRow, slipInfo: { imageUrl: "", provider: "slipok", reference: "REF-BOB", checkedAt: day(3), verified: true } },
        { ...gigRow, slipInfo: { imageUrl: "", provider: "slipok", reference: "REF-GIG", checkedAt: day(3), verified: true } },
      ],
    });
  });

  it("does the same for a bill in the oldest shape: no stage, no row ids, 'pending', a slip without publicId", async () => {
    await eraseAccount(ANN);
    const [annRow, bobRow] = old().participants;
    expect(noVersion(await storedBill(old()))).toEqual({
      ...without(old(), "__v"),
      participants: [
        { ...annRow, name: DELETED },
        { ...bobRow, slipInfo: { imageUrl: "", provider: "slipok", reference: "REF-OLD", checkedAt: day(2), verified: true } },
      ],
    });
  });

  it("changes only her row on someone else's bill: her name and her slip's picture", async () => {
    await eraseAccount(ANN);
    const [bobRow, annRow, catRow, guestAnn] = dinner().participants;
    expect(noVersion(await storedBill(dinner()))).toEqual({
      ...without(dinner(), "__v"),
      participants: [
        bobRow,
        { ...annRow, name: DELETED, slipInfo: { imageUrl: "", provider: "slipok", reference: "REF-ANN", checkedAt: day(3), verified: true } },
        catRow,
        guestAnn,
      ],
    });
  });

  it("gives no slip to a row that had none, and replaces her name on someone else's draft too", async () => {
    await eraseAccount(ANN);
    for (const b of [coffee(), bobDraft()]) {
      const [bobRow, annRow] = b.participants;
      const expected = { ...without(b, "__v"), participants: [bobRow, { ...annRow, name: DELETED }] };
      expect(noVersion(await storedBill(b))).toEqual(Object.fromEntries(Object.entries(expected).filter(([, v]) => v !== undefined)));
    }
  });

  it("removes the drafts she made and no other bill", async () => {
    await eraseAccount(ANN);
    const titles = (await Bill.find({}).sort({ _id: 1 }).lean()).map((b) => b.title);
    expect(titles).toEqual(["Trip", "Old lunch", "Dinner", "Coffee", "Bob's draft", "Stranger", "Trip again"]);
  });

  it("leaves a bill she is not on, and every other collection, exactly as stored", async () => {
    const before = await stored();
    await eraseAccount(ANN);
    const after = await stored();
    expect(await storedBill(stranger())).toEqual(stranger());
    for (const name of ["slipreferences", "notifications"]) expect(after[name]).toEqual(before[name]);
  });

  it("changes nothing on a second run, and destroys nothing again", async () => {
    await eraseAccount(ANN);
    const once = await stored();
    destroy.mockClear();
    expect(await eraseAccount(ANN)).toEqual({ ok: true, counts: { bills: 6, drafts: 0, pictures: 0 } });
    expect(await stored()).toEqual(once);
    expect(destroy).not.toHaveBeenCalled();
  });

  it("does the same whole job when the id comes in capitals", async () => {
    await eraseAccount(ANN);
    const lower = await stored();
    await seed();
    await eraseAccount(ANN.toUpperCase());
    expect(await stored()).toEqual(lower);
  });

  it("throws for something that is not an id, and changes nothing", async () => {
    const before = await stored();
    await expect(eraseAccount("ann")).rejects.toThrow(/account id/);
    expect(await stored()).toEqual(before);
    expect(destroy).not.toHaveBeenCalled();
  });
});

describe("eraseAccount: the account", () => {
  it("of an account with every field of the User model filled, only what the map keeps or replaces is left", async () => {
    const values: Record<string, unknown> = { String: "personal", Date: day(1), Boolean: true, Number: 7 };
    const full: Row = {};
    const paths = Object.entries(User.schema.paths).filter(([name]) => !["_id", "deletedAt"].includes(name));
    for (const [name, type] of paths) setAt(full, name, values[type.instance]);
    await User.collection.replaceOne({ _id: ann }, full);
    const before = (await User.collection.findOne({ _id: ann })) as unknown as Row;

    await eraseAccount(ANN);
    const after = (await User.collection.findOne({ _id: ann })) as unknown as Row;
    const rules = Object.entries(ERASE_MAP.User);
    const having = (start: string) => rules.filter(([, rule]) => rule.startsWith(start)).map(([name]) => name).sort();
    const keys = Object.keys(after).sort();
    expect(keys).toEqual([...having("keep"), ...having("replace")].sort());
    expect(keys.filter((k) => JSON.stringify(after[k]) === JSON.stringify(before[k]))).toEqual(having("keep"));
    expect(JSON.stringify(after)).not.toContain("personal");
  });

  it("leaves the account and its records when the caller says no at the end", async () => {
    const before = await User.collection.findOne({ _id: ann });
    await Notification.collection.insertOne({ userId: ann, title: "t" } as never);
    let seen: Row | null = null;
    const stillAllowed = async () => {
      seen = (await User.collection.findOne({ _id: ann })) as unknown as Row;
      return false;
    };
    expect(await eraseAccount(ANN, { stillAllowed })).toEqual({ refused: true, reason: "not-allowed", changed: true, bills: [] });
    // Asked while the account is already closed.
    expect(seen).toMatchObject({ email: "ann@example.com", disabledAt: expect.any(Date) });
    expect(await User.collection.findOne({ _id: ann })).toEqual({ ...before, disabledAt: null });
    expect(await Notification.countDocuments({ userId: ann })).toBe(1);
  });

  it("opens the account again when the question itself fails", async () => {
    await expect(eraseAccount(ANN, { stillAllowed: () => Promise.reject(new Error("down")) })).rejects.toThrow("down");
    expect(await User.countDocuments({ _id: ann, disabledAt: null })).toBe(1);
  });

  it("does not replace an account that was restored in the meantime", async () => {
    const original = Invite.updateMany.bind(Invite);
    vi.spyOn(Invite, "updateMany").mockImplementationOnce(((...args: Parameters<typeof original>) =>
      User.collection.updateOne({ _id: ann }, { $set: { disabledAt: null } }).then(() => original(...args))) as never);
    expect(await eraseAccount(ANN)).toMatchObject({ refused: true, reason: "changed-meanwhile", changed: true });
    expect(await User.collection.findOne({ _id: ann })).toMatchObject({ name: "Ann", email: "ann@example.com" });
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true });
  });

  it("removes what arrives while the account is being replaced", async () => {
    const original = User.replaceOne.bind(User);
    const row = audit(31, { ...byAnn, action: "LOGIN_BLOCKED", ...aboutAnn });
    vi.spyOn(User, "replaceOne").mockImplementationOnce(((...args: Parameters<typeof original>) =>
      FriendRelation.collection
        .insertOne({ pairKey: "late", requesterId: bob, addresseeId: ann, status: "pending" } as never)
        .then(() => AuditLog.collection.insertOne(row as never))
        .then(() => original(...args))) as never);
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true });
    expect(await FriendRelation.countDocuments()).toBe(0);
    expect(await AuditLog.collection.findOne({ _id: row._id as mongoose.Types.ObjectId })).toMatchObject(nobody);
  });
});

describe("eraseAccount: the audit trail", () => {
  it.each(auditCases())("%s", async (_name, row, change) => {
    await eraseAccount(ANN);
    const after = await AuditLog.collection.findOne({ _id: row._id as mongoose.Types.ObjectId });
    expect(after).toEqual({ ...(row.meta === undefined ? without(row, "meta") : row), ...(change ?? {}) });
  });
});

describe("eraseAccount: open money refuses, and changes nothing", () => {
  const named = (...bills: BillRow[]) => bills.map((b) => ({ id: String(b._id), title: b.title }));
  const withRow = (b: BillRow, index: number, change: Row): BillRow => ({
    ...b,
    participants: b.participants.map((p, i) => (i === index ? { ...p, ...change } : p)),
  });
  const unpaid = { paymentStatus: "unpaid", paidAt: undefined };

  const refusals: Array<[string, () => BillRow[]]> = [
    ["a User owes her", () => [withRow(trip(), 1, unpaid)]],
    ["a guest owes her", () => [withRow(trip(), 2, unpaid)]],
    ["a place nobody joined owes her", () => [withRow(trip(), 2, { ...unpaid, kind: "guest_placeholder", guestId: undefined })]],
    ["a User owes her on an old bill without a stage", () => [withRow(old(), 1, unpaid)]],
    ["a row with no status yet owes her", () => [withRow(trip(), 1, { paymentStatus: undefined })]],
    ["she owes on someone else's bill", () => [withRow(dinner(), 1, unpaid)]],
    ["she owes on someone else's old bill without a stage", () => [{ ...withRow(dinner(), 1, unpaid), stage: undefined }]],
    ["she owes on one bill and is owed on another", () => [withRow(trip(), 1, unpaid), withRow(dinner(), 1, unpaid)]],
  ];

  it.each(refusals)("%s", async (_name, open) => {
    const changed = open();
    await seed(allBills().map((b) => changed.find((c) => c._id.equals(b._id)) ?? b));
    const before = await stored();

    expect(await eraseAccount(ANN)).toEqual({ refused: true, changed: false, reason: "open-money", bills: named(...changed) });
    expect(await stored()).toEqual(before);
    expect(destroy).not.toHaveBeenCalled();
  });

  const allowed: Array<[string, () => BillRow]> = [
    ["her own row on her own bill is not marked paid", () => withRow(trip(), 0, unpaid)],
    ["her share on someone else's bill reads 'pending', which is paid", () => withRow(dinner(), 1, { paymentStatus: "pending" })],
    ["a share of hers is owed on a draft only", () => bobDraft()],
    ["her share rounds to 0.00", () => withRow(dinner(), 1, { ...unpaid, amount: 0.001 })],
  ];

  it.each(allowed)("runs when %s", async (_name, open) => {
    const changed = open();
    await seed(allBills().map((b) => (changed._id.equals(b._id) ? changed : b)));
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true });
    const row = (await storedBill(changed))?.participants.find((p) => String(p.userId) === ANN);
    const was = changed.participants.find((p) => String(p.userId) === ANN)!;
    expect(row).toMatchObject({ name: DELETED, amount: was.amount, paymentStatus: was.paymentStatus });
  });
});

describe("eraseAccount: a picture that cannot be removed changes no row", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it.each(ANN_PICTURES)("stops when %s fails, then completes on a second try", async (failing) => {
    await eraseAccount(ANN);
    const complete = await stored();
    await seed();
    const before = await stored();

    destroy.mockImplementation(async (id: string) => {
      if (id === failing) throw { message: "Service unavailable", http_code: 500 };
      return { result: "ok" };
    });
    const result = await eraseAccount(ANN);
    expect(result).toMatchObject({ refused: true, reason: "picture-failed" });
    expect(await stored()).toEqual(before);

    // The pictures of the first try are gone by now; Cloudinary says so.
    const gone = new Set(destroyed().filter((id) => id !== failing));
    destroy.mockReset();
    destroy.mockImplementation(async (id: string) => ({ result: gone.has(id) ? "not found" : "ok" }));
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true });
    expect(destroyed().sort()).toEqual(ANN_PICTURES);
    expect(await stored()).toEqual(complete);
  });

  it("names the bill that holds the picture", async () => {
    destroy.mockImplementation(async (id: string) => ({ result: id === "smartbill/slips/dinner-ann" ? "error" : "ok" }));
    expect(await eraseAccount(ANN)).toEqual({
      refused: true,
      changed: true,
      reason: "picture-failed",
      bills: [{ id: String(dinner()._id), title: "Dinner" }],
    });
  });

  it("asks for no more pictures once one has failed", async () => {
    const many = Array.from({ length: 23 }, (_, i) =>
      bill(20 + i, `Many ${i}`, ann, [user(ann, "Ann", 300, "paid")], { receiptImageUrl: urlOf(`smart-bill/many/${i}`), receiptImagePublicId: `smart-bill/many/${i}` }),
    );
    await seed(many);
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true, counts: { pictures: 23 } });
    expect(destroyed().sort()).toEqual(many.map((b) => b.receiptImagePublicId).sort());

    await seed(many);
    destroy.mockReset();
    destroy.mockRejectedValue(new Error("down"));
    expect(await eraseAccount(ANN)).toMatchObject({ refused: true, reason: "picture-failed" });
    expect(destroy.mock.calls.length).toBeLessThan(23);
  });

  // A call that timed out may have removed its picture all the same.
  it("does not say that nothing changed once it has asked for a picture to go, also when every call failed", async () => {
    destroy.mockRejectedValue(new Error("timeout"));
    expect(await eraseAccount(ANN)).toMatchObject({ refused: true, changed: true, reason: "picture-failed" });
  });

  it("stops before the first picture when an address on Cloudinary does not say which picture it is", async () => {
    const lost = old();
    lost.participants[1].slipInfo = { imageUrl: "https://res.cloudinary.com/other-cloud/image/upload/v1/x.jpg", reference: "REF-OLD", verified: true };
    await seed([trip(), lost, stranger()]);
    const before = await stored();
    expect(await eraseAccount(ANN)).toEqual({
      refused: true,
      changed: false,
      reason: "picture-unclear",
      bills: [{ id: String(lost._id), title: "Old lunch" }],
    });
    expect(await stored()).toEqual(before);
    expect(destroy).not.toHaveBeenCalled();
  });

  it("clears an old slip text that is no picture on Cloudinary, with nothing to destroy", async () => {
    const typed = old();
    typed.participants[1].slipInfo = { imageUrl: "slip.jpg", reference: "REF-OLD", verified: true };
    await seed([typed]);
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true, counts: { pictures: 0 } });
    expect(destroy).not.toHaveBeenCalled();
    expect((await storedBill(old()))?.participants[1].slipInfo).toEqual({ imageUrl: "", reference: "REF-OLD", verified: true });
  });
});

describe("eraseAccount: a picture another person's bill also shows is not destroyed", () => {
  const shared: Array<[string, Row]> = [
    ["as its receipt", { receiptImageUrl: urlOf("smart-bill/receipts/r1"), receiptImagePublicId: "smart-bill/receipts/r1" }],
    ["as its receipt, under another address", { receiptImageUrl: urlOf("smart-bill/receipts/other"), receiptImagePublicId: "smart-bill/receipts/r1" }],
    ["as its receipt, stored with the address only", { receiptImageUrl: urlOf("smart-bill/receipts/r1"), receiptImagePublicId: undefined }],
    ["as someone's slip", { participants: [user(bob, "Bob", 150, "paid"), user(cat, "Cat", 150, "paid", { slipInfo: slip("smartbill/slips/trip-bob", "REF-X") })] }],
    [
      "as someone's slip, under another address",
      { participants: [user(bob, "Bob", 150, "paid"), user(cat, "Cat", 150, "paid", { slipInfo: slip("smartbill/slips/trip-bob", "REF-X", { imageUrl: "" }) })] },
    ],
    [
      "as someone's slip, stored with the address only",
      { participants: [user(bob, "Bob", 150, "paid"), guest("Gig", 150, "paid", { slipInfo: slip("smartbill/slips/old-bob", "REF-X", { publicId: undefined }) })] },
    ],
  ];

  it.each(shared)("%s", async (_name, change) => {
    await seed(allBills().map((b) => (b.title === "Stranger" ? { ...b, ...change } : b)));
    const before = await stored();
    expect(await eraseAccount(ANN)).toEqual({
      refused: true,
      changed: false,
      reason: "picture-shared",
      bills: [{ id: String(stranger()._id), title: "Stranger" }],
    });
    expect(await stored()).toEqual(before);
    expect(destroy).not.toHaveBeenCalled();
  });
});

describe("eraseAccount: another person's address that cannot be read", () => {
  const base = "https://res.cloudinary.com/test-cloud/image/upload";
  const forms: Array<[string, (id: string) => string]> = [
    ["has no version", (id) => `${base}/${id}.jpg`],
    ["has a transformation", (id) => `${base}/w_200/v1/${id}.jpg`],
    ["has no file type", (id) => `${base}/v1/${id}`],
    ["is encoded", (id) => `${base}/${encodeURIComponent(id)}.jpg`],
  ];
  const places: Array<[string, (url: string) => Row]> = [
    ["receipt", (url) => ({ receiptImageUrl: url, receiptImagePublicId: "" })],
    ["slip", (url) => ({ participants: [user(cat, "Cat", 150, "paid", { slipInfo: { imageUrl: url, publicId: "", reference: "REF-X" } })] })],
  ];
  const onStranger = (change: Row) => allBills().map((b) => (b.title === "Stranger" ? { ...b, ...change } : b));

  describe.each(places)("on their %s", (_place, change) => {
    it.each(forms)("refuses when it %s and names a picture to destroy", async (_form, address) => {
      await seed(onStranger(change(address("smartbill/slips/trip-bob"))));
      const before = await stored();
      expect(await eraseAccount(ANN)).toEqual({
        refused: true,
        changed: false,
        reason: "picture-unclear",
        bills: [{ id: String(stranger()._id), title: "Stranger" }],
      });
      expect(await stored()).toEqual(before);
      expect(destroy).not.toHaveBeenCalled();
    });

    it.each(forms)("runs when it %s and names none of them", async (_form, address) => {
      await seed(onStranger(change(address("smartbill/slips/somebody-else"))));
      expect(await eraseAccount(ANN)).toMatchObject({ ok: true, counts: { pictures: 7 } });
    });
  });

  it("is not read at all when there is no picture to destroy", async () => {
    await seed([coffee(), stranger()]);
    const find = vi.spyOn(Bill, "find");
    const write = vi.spyOn(Bill, "updateMany");
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true, counts: { pictures: 0 } });
    const beforeWrites = find.mock.invocationCallOrder.filter((n) => n < write.mock.invocationCallOrder[0]);
    expect(beforeWrites).toHaveLength(1);
  });
});

describe("eraseAccount: a picture whose id cannot be trusted destroys nothing", () => {
  const onTrip = (more: Row) => allBills().map((b) => (b.title === "Trip" ? { ...b, ...more } : b));
  const cases: Array<[string, () => BillRow[], EraseReason, () => BillRow]> = [
    [
      "her own address beside the id of another picture",
      () => onTrip({ receiptImagePublicId: "smart-bill/receipts/stranger" }),
      "picture-unclear",
      trip,
    ],
    [
      "an id outside the folders this app uploads to",
      () => onTrip({ receiptImageUrl: urlOf("site/logo"), receiptImagePublicId: "site/logo" }),
      "picture-unclear",
      trip,
    ],
    [
      "an id outside those folders with no address",
      () => onTrip({ receiptImageUrl: "", receiptImagePublicId: "site/logo" }),
      "picture-unclear",
      trip,
    ],
    [
      "a Cloudinary address that gives no id, beside a stored id",
      () => onTrip({ receiptImageUrl: "https://res.cloudinary.com/other-cloud/image/upload/v1/x.jpg" }),
      "picture-unclear",
      trip,
    ],
    [
      "another person's address-only slip whose id was copied onto her bill",
      () =>
        allBills().map((b) => {
          if (b.title === "Trip") return { ...b, receiptImageUrl: "", receiptImagePublicId: "smartbill/slips/stranger-cat" };
          if (b.title !== "Stranger") return b;
          // An older upload of the same picture: the address differs, the id does not.
          const imageUrl = urlOf("smartbill/slips/stranger-cat").replace("v1700000000", "v1600000000");
          return { ...b, participants: [b.participants[0], { ...b.participants[1], slipInfo: { imageUrl, reference: "REF-X" } }] };
        }),
      "picture-shared",
      stranger,
    ],
  ];

  it.each(cases)("%s", async (_name, bills, reason, named) => {
    await seed(bills());
    const before = await stored();
    expect(await eraseAccount(ANN)).toEqual({ refused: true, changed: false, reason, bills: [{ id: String(named()._id), title: named().title }] });
    expect(await stored()).toEqual(before);
    expect(destroy).not.toHaveBeenCalled();
  });
});

describe("eraseAccount: a run that stops half way", () => {
  const READS_AND_WRITES = [
    "find", "findOne", "aggregate", "updateOne", "updateMany", "findOneAndUpdate", "replaceOne", "bulkWrite", "insertMany", "create", "deleteOne", "deleteMany",
  ] as const;

  /** Notes each database call and each picture call in order; the database call numbered `failAt` throws instead of running. */
  function watch(failAt = Infinity): string[] {
    const steps: string[] = [];
    let calls = 0;
    type Statics = Record<(typeof READS_AND_WRITES)[number], (...args: unknown[]) => unknown>;
    for (const model of [Bill, AuditLog, User, FriendRelation, Invite, LineLinkCode, Notification, NotificationSettings]) {
      const statics = model as unknown as Statics;
      for (const method of READS_AND_WRITES) {
        const original = statics[method].bind(model);
        vi.spyOn(statics, method).mockImplementation((...args) => {
          calls += 1;
          if (calls === failAt) throw new Error(`stopped at ${calls}`);
          steps.push(`${model.modelName}.${method}`);
          return original(...args);
        });
      }
    }
    destroy.mockImplementation(async () => {
      steps.push("destroy");
      return { result: "ok" };
    });
    return steps;
  }

  it("reads and checks, destroys every picture, writes (audit rows before names), reads again, then closes and replaces the account", async () => {
    const steps = watch();
    await eraseAccount(ANN);
    const lastPicture = steps.lastIndexOf("destroy");
    expect(steps.slice(0, steps.indexOf("destroy"))).toEqual(["User.findOne", "Bill.find", "Bill.find"]);
    expect(steps.filter((s) => s === "destroy")).toHaveLength(7);
    expect(steps.slice(lastPicture + 1).filter((s, i, all) => s !== all[i - 1])).toEqual([
      "Bill.updateMany",
      "AuditLog.updateMany",
      "Bill.updateMany",
      "Bill.deleteMany",
      "Bill.find",
      "AuditLog.findOne",
      // The account is closed; what was left until then goes.
      "User.updateOne",
      "Bill.updateMany",
      "Bill.find",
      "Bill.updateMany",
      "AuditLog.updateMany",
      "Bill.updateMany",
      "Bill.deleteMany",
      "Bill.find",
      "AuditLog.findOne",
      "FriendRelation.deleteMany",
      "Notification.deleteMany",
      "Notification.updateMany",
      "NotificationSettings.deleteMany",
      "LineLinkCode.deleteMany",
      // The invitations to the person's shared rounds, in other people's bells.
      "Notification.deleteMany",
      "Invite.updateMany",
      "AuditLog.updateMany",
      "User.replaceOne",
      // Once more, for what others wrote in between.
      "FriendRelation.deleteMany",
      "Notification.deleteMany",
      "Notification.updateMany",
      "NotificationSettings.deleteMany",
      "LineLinkCode.deleteMany",
      // The invitations to the person's shared rounds, in other people's bells.
      "Notification.deleteMany",
      "Invite.updateMany",
      "AuditLog.updateMany",
    ]);
  });

  it("can be run again after a failure at any step, and ends in the same state", async () => {
    const all = watch();
    await eraseAccount(ANN);
    vi.restoreAllMocks();
    // The version counts writes to a bill, and a second run writes once more.
    const state = async () => {
      const all = await stored();
      return { ...all, bills: all.bills.map(noVersion) };
    };
    const complete = await state();
    const databaseCalls = all.filter((s) => s !== "destroy").length;
    expect(databaseCalls).toBeGreaterThanOrEqual(6);

    for (let failAt = 1; failAt <= databaseCalls; failAt += 1) {
      await seed();
      const heldBefore = await picturesHeld();
      destroy.mockReset();
      watch(failAt);
      await expect(eraseAccount(ANN), `call ${failAt}`).rejects.toThrow(`stopped at ${failAt}`);
      vi.restoreAllMocks();

      // Half way: no row has lost a picture that still exists, and nobody else's bill moved.
      const gone = destroyed();
      const held = await picturesHeld();
      expect(heldBefore.filter((id) => !held.includes(id) && !gone.includes(id)), `call ${failAt}`).toEqual([]);
      expect(await storedBill(stranger()), `call ${failAt}`).toEqual(stranger());

      destroy.mockReset();
      destroy.mockImplementation(async (id: string) => ({ result: gone.includes(id) ? "not found" : "ok" }));
      expect(await eraseAccount(ANN), `call ${failAt}`).toMatchObject({ ok: true });
      expect(await state(), `call ${failAt}`).toEqual(complete);

    }
  }, 60_000);
});

describe("eraseAccount: someone else writes while it runs", () => {
  /** Runs `change` once, while the first picture is being destroyed. */
  function meanwhile(change: () => Promise<unknown>) {
    let done = false;
    destroy.mockImplementation(async () => {
      if (!done) {
        done = true;
        await change();
      }
      return { result: "ok" };
    });
  }

  it("a page that read a bill before cannot save the person's name and slip back", async () => {
    const stale = (await Bill.findById(dinner()._id))!;
    await eraseAccount(ANN);
    stale.participants[2].paymentStatus = "paid";
    stale.markModified("participants");
    await expect(stale.save()).rejects.toMatchObject({ name: "VersionError" });
    expect((await storedBill(dinner()))?.participants[1]).toMatchObject({ name: DELETED, slipInfo: { imageUrl: "" } });
  });

  it("a page that read a bill stored without a version cannot save the name back either", async () => {
    await Bill.collection.updateOne({ _id: dinner()._id }, { $unset: { __v: 1 } });
    const stale = (await Bill.findById(dinner()._id))!;
    await eraseAccount(ANN);
    stale.participants[2].paymentStatus = "paid";
    stale.markModified("participants");
    await expect(stale.save()).rejects.toMatchObject({ name: "VersionError" });
    expect((await storedBill(dinner()))?.participants[1]).toMatchObject({ name: DELETED, slipInfo: { imageUrl: "" } });
  });

  it("a bill stored without a version can still be saved, also twice", async () => {
    await Bill.collection.updateOne({ _id: dinner()._id }, { $unset: { __v: 1 } });
    const doc = (await Bill.findById(dinner()._id))!;
    for (const status of ["paid", "unpaid"] as const) {
      doc.participants[2].paymentStatus = status;
      doc.markModified("participants");
      await doc.save();
    }
    expect((await storedBill(dinner()))?.participants[2].paymentStatus).toBe("unpaid");
  });

  it("a slip that arrives during the run is removed before the run says ok", async () => {
    meanwhile(() =>
      Bill.collection.updateOne({ _id: trip()._id }, { $set: { "participants.1.slipInfo": slip("smartbill/slips/late", "REF-LATE") } }),
    );
    expect(await eraseAccount(ANN)).toEqual({ ok: true, counts: { bills: 6, drafts: 1, pictures: 8 } });
    expect(destroyed()).toContain("smartbill/slips/late");
    expect((await storedBill(trip()))?.participants[1].slipInfo).toMatchObject({ imageUrl: "", reference: "REF-LATE" });
  });

  it("a draft made during the run is removed before the run says ok", async () => {
    const late = bill(8, "Late draft", ann, [user(ann, "Ann", 300, "unpaid")], { stage: "draft", receiptImageUrl: urlOf("smart-bill/receipts/late"), receiptImagePublicId: "smart-bill/receipts/late" });
    meanwhile(() => Bill.collection.insertOne(late));
    expect(await eraseAccount(ANN)).toEqual({ ok: true, counts: { bills: 6, drafts: 2, pictures: 8 } });
    expect(destroyed()).toContain("smart-bill/receipts/late");
    expect(await storedBill(late)).toBeNull();
  });

  it("a published bill with open money that arrives during the run refuses, and stays", async () => {
    const late = bill(8, "Late bill", ann, [user(ann, "Ann", 150, "paid"), user(bob, "Bob", 150, "unpaid")]);
    meanwhile(() => Bill.collection.insertOne(late));
    expect(await eraseAccount(ANN)).toEqual({ refused: true, changed: true, reason: "open-money", bills: [{ id: String(late._id), title: "Late bill" }] });
    const [annRow, bobRow] = late.participants;
    expect(noVersion(await storedBill(late))).toEqual({ ...without(late, "__v"), participants: [{ ...annRow, name: DELETED }, bobRow] });
  });

  it("her name and an audit row of hers that arrive after the writes are removed too", async () => {
    const late = bill(8, "Late paid", bob, [user(bob, "Bob", 150, "paid"), user(ann, "Ann", 150, "paid")]);
    const row = audit(30, { ...byAnn, action: "LOGIN", ...aboutAnn });
    const original = Bill.deleteMany.bind(Bill);
    let done = false;
    vi.spyOn(Bill, "deleteMany").mockImplementation(((...args: Parameters<typeof original>) =>
      original(...args).then(async (answer) => {
        if (!done) {
          done = true;
          await Bill.collection.insertOne(late);
          await AuditLog.collection.insertOne(row);
        }
        return answer;
      })) as unknown as typeof Bill.deleteMany);
    expect(await eraseAccount(ANN)).toMatchObject({ ok: true });
    expect((await storedBill(late))?.participants[1]).toMatchObject({ name: DELETED });
    expect(await AuditLog.collection.findOne({ _id: row._id as mongoose.Types.ObjectId })).toMatchObject(nobody);
  });

  it("writes that keep arriving end in 'changed-meanwhile' after three runs", async () => {
    let n = 40;
    destroy.mockImplementation(async () => {
      n += 1;
      await Bill.collection.insertOne(
        bill(n, `Again ${n}`, ann, [user(ann, "Ann", 300, "paid")], { stage: "draft", receiptImageUrl: urlOf(`smart-bill/more/${n}`), receiptImagePublicId: `smart-bill/more/${n}` }),
      );
      return { result: "ok" };
    });
    const result = await eraseAccount(ANN);
    expect(result).toMatchObject({ refused: true, changed: true, reason: "changed-meanwhile" });
    // Seven pictures in the first run, then the seven new ones, then those again.
    expect(destroy).toHaveBeenCalledTimes(21);
    expect(await Bill.countDocuments({ createdBy: ann, stage: "draft" })).toBe(7);
  });

  const lateDraft = (more: Row) =>
    bill(8, "Late draft", ann, [user(ann, "Ann", 300, "unpaid")], { stage: "draft", ...more });
  const lateReceipt = { receiptImageUrl: urlOf("smart-bill/receipts/late"), receiptImagePublicId: "smart-bill/receipts/late" };

  const laterRefusals: Array<[EraseReason, () => Promise<unknown>, string]> = [
    [
      "picture-shared",
      async () => {
        await Bill.collection.insertOne(lateDraft(lateReceipt));
        await Bill.collection.updateOne({ _id: stranger()._id }, { $set: lateReceipt });
      },
      "Stranger",
    ],
    [
      "picture-unclear",
      () => Bill.collection.insertOne(lateDraft({ receiptImageUrl: "https://res.cloudinary.com/other-cloud/image/upload/v1/x.jpg" })),
      "Late draft",
    ],
    ["picture-failed", () => Bill.collection.insertOne(lateDraft(lateReceipt)), "Late draft"],
  ];

  it.each(laterRefusals)("'%s' from a later run says that things were changed", async (reason, change, title) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let done = false;
    destroy.mockImplementation(async (id: string) => {
      if (id === "smart-bill/receipts/late") throw new Error("down");
      if (!done) {
        done = true;
        await change();
      }
      return { result: "ok" };
    });
    expect(await eraseAccount(ANN)).toMatchObject({ refused: true, changed: true, reason, bills: [{ title }] });
  });

  const onDraft: Array<[string, Row, string]> = [
    [
      "a receipt",
      { receiptImageUrl: urlOf("smart-bill/receipts/late"), receiptImagePublicId: "smart-bill/receipts/late" },
      "smart-bill/receipts/late",
    ],
    ["a receipt with an address only", { receiptImageUrl: urlOf("smart-bill/receipts/late"), receiptImagePublicId: "" }, "smart-bill/receipts/late"],
    ["a slip", { "participants.1.slipInfo": slip("smartbill/slips/late", "REF-LATE") }, "smartbill/slips/late"],
  ];

  it.each(onDraft)("%s put on an existing draft during the run is destroyed, not lost with the draft", async (_name, change, id) => {
    meanwhile(() => Bill.collection.updateOne({ _id: draft()._id }, { $set: change }));
    expect(await eraseAccount(ANN)).toEqual({ ok: true, counts: { bills: 6, drafts: 1, pictures: 8 } });
    expect(destroyed()).toContain(id);
    expect(await storedBill(draft())).toBeNull();
  });

  const versions: Array<[string, Row]> = [
    ["without a version", { $unset: { __v: 1 } }],
    ["with a null version", { $set: { __v: null } }],
    ["with version 0", { $set: { __v: 0 } }],
  ];

  describe.each(versions)("a bill stored %s", (_name, change) => {
    const load = async () => {
      await Bill.collection.updateOne({ _id: dinner()._id }, change);
      return (await Bill.findById(dinner()._id))!;
    };
    type Doc = Awaited<ReturnType<typeof load>>;
    // One field of one row. A save of the whole array also raises the version,
    // which MongoDB refuses on a null one, whatever the hook in models/bill.ts does.
    const mark = (doc: Doc, status: "paid" | "unpaid") => {
      doc.participants[2].paymentStatus = status;
      return doc.save();
    };
    const status = async () => (await storedBill(dinner()))?.participants[2].paymentStatus;

    it("can be saved twice in a row", async () => {
      const doc = await load();
      await mark(doc, "paid");
      await mark(doc, "unpaid");
      expect(await status()).toBe("unpaid");
    });

    it("cannot save the name back after an erasure", async () => {
      const stale = await load();
      await eraseAccount(ANN);
      stale.markModified("participants");
      await expect(mark(stale, "paid")).rejects.toMatchObject({ name: "VersionError" });
      expect((await storedBill(dinner()))?.participants[1]).toMatchObject({ name: DELETED });
    });

    it("can be saved after a save that failed", async () => {
      const doc = await load();
      vi.spyOn(Bill.collection, "updateOne").mockRejectedValueOnce(new Error("down"));
      await expect(mark(doc, "paid")).rejects.toThrow("down");
      await mark(doc, "paid");
      expect(await status()).toBe("paid");
    });

    it.each(["a save", "a save that failed"])("can still be deleted through the same document after %s", async (kind) => {
      const doc = await load();
      if (kind === "a save that failed") vi.spyOn(Bill.collection, "updateOne").mockRejectedValueOnce(new Error("down"));
      await mark(doc, "paid").catch(() => undefined);
      // Someone else's write gives the row a new version.
      await Bill.collection.updateOne({ _id: dinner()._id }, { $set: { __v: 7 } });
      await doc.deleteOne();
      expect(await storedBill(dinner())).toBeNull();
    });
  });

  it("a draft opened in the meantime is a published bill now, and stays", async () => {
    meanwhile(() => Bill.collection.updateOne({ _id: draft()._id }, { $set: { stage: "active" } }));
    expect(await eraseAccount(ANN)).toMatchObject({ refused: true, reason: "open-money", bills: [{ title: "Ann's draft" }] });
    expect((await storedBill(draft()))?.participants[0]).toMatchObject({ name: DELETED, amount: 150 });
  });
});
