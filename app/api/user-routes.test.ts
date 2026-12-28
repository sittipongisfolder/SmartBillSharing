import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Only who is signed in, the outgoing notices and the network are mocked.
// The routes, requireUser, mongoose and the database are real. Anything that
// would leave the machine (LINE, Cloudinary, the OCR and slip services, all
// with production keys) is stubbed so a missing guard fails here and calls
// nobody.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => {
  const send = vi.fn(async () => undefined);
  return {
    sendLunchNotice: send,
    notifyBillCreatedOwner: send,
    notifyBillAddedYou: send,
    notifyBillUpdated: send,
    notifyBillStatusChanged: send,
    notifyGuestPaidToOwner: send,
    notifyBillClosed: send,
    notifyFriendRequest: send,
    sendTripNotice: send,
    sendPaymentReminder: vi.fn(async () => "app"),
  };
});
vi.mock("@/lib/lineNotify", () => ({ pushToUserLine: vi.fn(async () => undefined), pushToUserLineWithImage: vi.fn(async () => undefined) }));
vi.mock("@/lib/cloudinary", () => ({
  cloudinary: { uploader: { upload_stream: () => { throw new Error("network is off in tests"); } } },
  uploadSlipBuffer: () => { throw new Error("network is off in tests"); },
  uploadBillReceiptBuffer: () => { throw new Error("network is off in tests"); },
  deleteByPublicId: async () => undefined,
}));

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { buildPairKey } from "@/models/friendRelation";
import { hashToken } from "@/lib/tokens";

const ADMIN_NOT_A_USER = "บัญชีผู้ดูแลระบบใช้ส่วนนี้ไม่ได้";
const METHODS = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

// ---------------------------------------------------------------------------
// The classification. Every route file under app/api is in exactly one class:
//   user          : a signed-in User only; an Admin is refused (this ticket)
//   admin         : an Admin only (tested in app/api/admin/non-admin.test.ts)
//   auth-security : NextAuth and the account security actions, open to both roles
//   public        : no session: register, the emailed link, password reset, guest pages, LINE webhook, cron
// A route file added without a line here fails "classifies every route".
// ---------------------------------------------------------------------------
type Class = "user" | "admin" | "auth-security" | "public";
const CLASSES: Record<string, Class> = {
  "account/email-verification": "user",
  "account/profile": "user",
  "bills": "user",
  "bills/draft": "user",
  "bills/[billId]": "user",
  "bills/[billId]/draft": "user",
  "bills/[billId]/invite": "user",
  "bills/[billId]/participants": "user",
  "bills/[billId]/publish": "user",
  "bills/[billId]/remind": "user",
  "bills/[billId]/slip-check": "user",
  "friends/accept": "user",
  "friends/list": "user",
  "friends/reject": "user",
  "friends/remove": "user",
  "friends/request": "user",
  "friends/request-status": "user",
  "friends/requests": "user",
  "line/link-code": "user",
  "line/status": "user",
  "line/unlink": "user",
  "notifications": "user",
  "notifications/clear": "user",
  "notifications/mark-read": "user",
  "notifications/settings": "user",
  "ocr": "user",
  "ocr/upload-receipt": "user",
  "lunch": "user",
  "lunch/places": "user",
  "lunch/turn": "user",
  "lunch/places/[placeId]": "user",
  "lunch/rounds": "user",
  "lunch/rounds/[roundId]": "user",
  "lunch/rounds/[roundId]/strike": "user",
  "lunch/rounds/[roundId]/spin": "user",
  "trips": "user",
  "trips/[tripId]": "user",
  "trips/[tripId]/bills": "user",
  "trips/[tripId]/summary": "user",
  "trips/[tripId]/transfers/[transferId]": "user",
  "trips/[tripId]/transfers/[transferId]/remind": "user",
  "trips/[tripId]/transfers/[transferId]/slip": "user",
  "users": "user",

  "admin/activity": "admin",
  "admin/bills": "admin",
  "admin/bills/[billId]": "admin",
  "admin/trips/[tripId]/transfers/[transferId]": "admin",
  "admin/overview": "admin",
  "admin/service-health": "admin",
  "admin/service-health/quota": "admin",
  "admin/users": "admin",
  "admin/users/[userId]": "admin",
  "admin/users/[userId]/export": "admin",

  "account/change-password": "auth-security",
  "account/sessions": "auth-security",
  "auth/[...nextauth]": "auth-security",

  "auth/forgot-password": "public",
  "auth/resend-verification": "public",
  "auth/reset-password": "public",
  "auth/verify-email": "public",
  "cron/daily-unpaid-summary": "public",
  "guest/access/[token]/bill": "public",
  "guest/join": "public",
  "line/webhook": "public",
  "register": "public",
};

const apiRoot = path.dirname(fileURLToPath(import.meta.url));
const routesOnDisk = readdirSync(apiRoot, { recursive: true, encoding: "utf8" })
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => path.posix.basename(f) === "route.ts")
  .map((f) => f.replace(/\/?route\.ts$/, ""))
  .sort();
const routesOf = (cls: Class) => routesOnDisk.filter((r) => CLASSES[r] === cls);

async function load(route: string): Promise<Partial<Record<Method, Handler>>> {
  return (await import(path.join(apiRoot, route, "route.ts"))) as Partial<Record<Method, Handler>>;
}

// ---------------------------------------------------------------------------
// The data. The signed-in account owns a draft and an active bill, has a
// friend, requests, notices and a linked LINE account, so a call that gets
// through the guard has something to write. The Admin tests send the SAME
// account with role "admin": an Admin who still holds such data from before.
// ---------------------------------------------------------------------------
const id = () => new mongoose.Types.ObjectId();
const me = id();
const friend = id(); // accepted friend
const asker = id(); // asked me to be friends
const rejected = id(); // asked me too, to be rejected
const stranger = id(); // gets a friend request from me
const asked = id(); // I asked, to be cancelled
const activeBill = id();
const draftBill = id();
const guestDraft = id();
const ownPlace = id();
const ownRound = id();
const ROUND_SHOPS = [1, 2, 3].map((n) => ({ key: `osm:node/${n}`, name: `Shop ${n}` }));
const emptyTrip = id();
const billTrip = id(); // holds tripBill
const tripBill = id();
const summedTrip = id();
const toMe = id(); // a Transfer the friend owes me
const fromMe = id(); // a Transfer I owe the asker
const myRow = id();
const friendRow = id();
const guestRow = id();
const guestId = id();
const db = () => mongoose.connection.db!;

const PASSWORD = "correct horse 1";
const sessionAs = (role: string | undefined) => ({
  user: { id: String(me), name: "Owner", email: "owner@example.com", ...(role ? { role } : {}) },
});

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

/** Empties the database and seeds the data above. */
async function seed() {
  await clearTestMongo();
  getServerSession.mockReset();
  // Secrets a route reads once a call is let through (made up, for this test only).
  vi.stubEnv("INVITE_TOKEN_SECRET", "test-invite-secret");
  vi.stubEnv("LINE_LINK_CODE_SALT", "test-salt");
  vi.stubGlobal("fetch", async () => {
    throw new Error("network is off in tests");
  });
  const user = (_id: mongoose.Types.ObjectId, name: string, extra: object = {}) => ({
    _id,
    name,
    email: `${name.toLowerCase()}@example.com`,
    password: "x",
    role: "user",
    ...extra,
  });
  await db().collection("users").insertMany([
    user(me, "Owner", { password: await bcrypt.hash(PASSWORD, 4), line: { userId: "U123", linkedAt: new Date() }, lineNotifyEnabled: true }),
    user(friend, "Friend"),
    user(asker, "Asker"),
    user(rejected, "Rejected"),
    user(stranger, "Stranger"),
    user(asked, "Asked"),
  ]);
  const relation = (a: mongoose.Types.ObjectId, b: mongoose.Types.ObjectId, status: string) => ({
    pairKey: buildPairKey(String(a), String(b)),
    requesterId: a,
    addresseeId: b,
    status,
  });
  await db().collection("friendrelations").insertMany([
    relation(me, friend, "accepted"),
    relation(asker, me, "pending"),
    relation(rejected, me, "pending"),
    relation(me, asked, "pending"),
  ]);
  const participants = [
    { _id: myRow, kind: "user", userId: me, name: "Owner", amount: 60, paymentStatus: "paid" },
    { _id: friendRow, kind: "user", userId: friend, name: "Friend", amount: 60, paymentStatus: "unpaid" },
  ];
  const bill = (_id: mongoose.Types.ObjectId, stage: string, rows: object[]) => ({
    _id,
    title: "Dinner",
    items: [{ items: "Pizza", price: 120 }],
    totalPrice: 120,
    splitType: "percentage",
    participants: rows,
    createdBy: me,
    createdAt: new Date(),
    stage,
    billStatus: "unpaid",
  });
  await db().collection("bills").insertMany([
    bill(activeBill, "active", participants),
    bill(draftBill, "draft", participants),
    bill(guestDraft, "draft", [participants[0], { _id: guestRow, kind: "guest_placeholder", name: "Guest", amount: 60, paymentStatus: "unpaid" }]),
  ]);
  await db().collection("bills").insertOne({ ...bill(tripBill, "active", participants), tripId: billTrip });
  const transfer = (_id: mongoose.Types.ObjectId, fromId: mongoose.Types.ObjectId, toId: mongoose.Types.ObjectId) => ({ _id, fromId, toId, amount: 60, status: "unpaid" });
  const trip = (_id: mongoose.Types.ObjectId, extra: object = {}) => ({ _id, name: "Trip", makerId: me, people: [me, friend], status: "open", transfers: [], createdAt: new Date(), ...extra });
  await db().collection("lunchplaces").insertOne({ _id: ownPlace, ownerId: me, name: "Mine", mapUrl: "", createdAt: new Date() });
  await db().collection("lunchrounds").insertOne({ _id: ownRound, makerId: me, people: [me, friend], shops: ROUND_SHOPS, strikes: [], results: [], expiresAt: new Date(Date.now() + 3_600_000), createdAt: new Date(), __v: 0 });
  await db().collection("trips").insertMany([
    trip(emptyTrip),
    trip(billTrip),
    trip(summedTrip, { people: [me, friend, asker], status: "summed", summingAt: new Date(), summedAt: new Date(), transfers: [transfer(toMe, friend, me), transfer(fromMe, me, asker)] }),
  ]);
  await db().collection("notifications").insertOne({ userId: me, type: "BILL_UPDATED", isRead: false, createdAt: new Date() });
}
beforeEach(seed);

/** Every document of every collection, to show whether a call wrote anything. */
async function wholeDatabase() {
  const collections = (await db().collections()).sort((a, b) => a.collectionName.localeCompare(b.collectionName));
  return Promise.all(collections.map(async (c) => [c.collectionName, await c.find().toArray()] as const));
}

// ---------------------------------------------------------------------------
// One scenario per handler of a User route: a request whose body WRITES if the
// call gets through the guard (so a 403 from some later check cannot hide a
// missing guard), and whether it does write with a User session.
// ---------------------------------------------------------------------------
type Scenario = { round?: mongoose.Types.ObjectId; place?: mongoose.Types.ObjectId; bill?: mongoose.Types.ObjectId; trip?: mongoose.Types.ObjectId; transfer?: mongoose.Types.ObjectId; writes: boolean; build: () => { url?: string; body?: unknown; form?: FormData } };
const participantsWithShares = [
  { kind: "user", userId: String(me), name: "Owner", amount: 72 },
  { kind: "user", userId: String(friend), name: "Friend", amount: 48 },
];
const fullBill = {
  title: "Changed",
  splitType: "percentage",
  items: [{ items: "Pizza", price: 120 }],
  totalPrice: 120,
  participants: participantsWithShares,
};
const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], "x.png", { type: "image/png" });
const imageForm = (extra: Record<string, string> = {}) => {
  const form = new FormData();
  form.set("file", png());
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return form;
};

const SCENARIOS: Record<string, Partial<Record<Method, Scenario>>> = {
  // The seeded account has no emailVerifiedAt, so a call that gets through writes a record.
  "account/email-verification": { POST: { writes: true, build: () => ({}) } },
  "account/profile": {
    GET: { writes: false, build: () => ({}) },
    PATCH: { writes: true, build: () => ({ body: { name: "Changed" } }) },
  },
  bills: {
    GET: { writes: false, build: () => ({}) },
    POST: { writes: true, build: () => ({ body: { title: "Dinner", splitType: "percentage", items: [{ items: "Pizza", price: 120 }], totalPrice: 120, participants: participantsWithShares } }) },
  },
  "bills/draft": {
    GET: { writes: false, build: () => ({}) },
    POST: { writes: true, build: () => ({ body: { splitType: "percentage", title: "Dinner", items: [{ items: "Pizza", price: 120 }], participants: participantsWithShares } }) },
  },
  "bills/[billId]": {
    GET: { bill: activeBill, writes: false, build: () => ({}) },
    PATCH: { bill: activeBill, writes: true, build: () => ({ body: { participants: participantsWithShares } }) },
    DELETE: { bill: activeBill, writes: true, build: () => ({}) },
  },
  "bills/[billId]/draft": {
    PATCH: { bill: draftBill, writes: true, build: () => ({ body: fullBill }) },
  },
  "bills/[billId]/invite": {
    GET: { bill: guestDraft, writes: false, build: () => ({}) },
    POST: { bill: guestDraft, writes: true, build: () => ({ body: { participantId: String(guestRow) } }) },
  },
  "bills/[billId]/participants": {
    PATCH: { bill: activeBill, writes: true, build: () => ({ body: { userId: String(friend), paymentStatus: "paid" } }) },
  },
  "bills/[billId]/publish": {
    PATCH: { bill: draftBill, writes: true, build: () => ({ body: fullBill }) },
  },
  "bills/[billId]/remind": {
    GET: { bill: activeBill, writes: false, build: () => ({}) },
    POST: { bill: activeBill, writes: true, build: () => ({}) },
  },
  "bills/[billId]/slip-check": {
    // Reaches the slip service, which is off here: the call writes only a rate-limit row at most.
    POST: { bill: activeBill, writes: false, build: () => ({ form: imageForm({ userId: String(me) }) }) },
  },
  "friends/accept": { POST: { writes: true, build: () => ({ body: { fromUserId: String(asker) } }) } },
  "friends/list": { GET: { writes: false, build: () => ({}) } },
  "friends/reject": { POST: { writes: true, build: () => ({ body: { fromUserId: String(rejected) } }) } },
  "friends/remove": { POST: { writes: true, build: () => ({ body: { friendUserId: String(friend) } }) } },
  "friends/request": {
    POST: { writes: true, build: () => ({ body: { targetUserId: String(stranger) } }) },
    DELETE: { writes: true, build: () => ({ body: { targetUserId: String(asked) } }) },
  },
  "friends/request-status": { GET: { writes: false, build: () => ({ url: `http://localhost/api/x?userId=${friend}` }) } },
  "friends/requests": { GET: { writes: false, build: () => ({}) } },
  "line/link-code": { POST: { writes: true, build: () => ({}) } },
  "line/status": { GET: { writes: false, build: () => ({}) } },
  "line/unlink": { POST: { writes: true, build: () => ({}) } },
  notifications: { GET: { writes: false, build: () => ({}) } },
  "notifications/clear": { POST: { writes: true, build: () => ({}) } },
  "notifications/mark-read": { POST: { writes: true, build: () => ({ body: { all: true } }) } },
  "notifications/settings": {
    GET: { writes: false, build: () => ({}) },
    PATCH: { writes: true, build: () => ({ body: { dailySummaryEnabled: true } }) },
  },
  // These two spend paid quota outside; a User call is stopped by the stubbed network.
  ocr: { POST: { writes: false, build: () => ({ form: imageForm() }) } },
  "ocr/upload-receipt": { POST: { writes: false, build: () => ({ form: imageForm({ billId: String(activeBill) }) }) } },
  trips: {
    GET: { writes: false, build: () => ({}) },
    POST: { writes: true, build: () => ({ body: { name: "New", people: [String(friend)] } }) },
  },
  "trips/[tripId]": {
    GET: { trip: billTrip, writes: false, build: () => ({}) },
    PATCH: { trip: emptyTrip, writes: true, build: () => ({ body: { name: "Changed" } }) },
    DELETE: { trip: emptyTrip, writes: true, build: () => ({}) },
  },
  "trips/[tripId]/bills": {
    GET: { trip: billTrip, writes: false, build: () => ({}) },
    POST: { trip: emptyTrip, writes: true, build: () => ({ body: { billId: String(activeBill) } }) },
    DELETE: { trip: billTrip, writes: true, build: () => ({ body: { billId: String(tripBill) } }) },
  },
  "trips/[tripId]/summary": {
    POST: { trip: billTrip, writes: true, build: () => ({ body: { transfers: [{ from: String(friend), to: String(me), amount: 60 }] } }) },
    DELETE: { trip: summedTrip, writes: true, build: () => ({}) },
  },
  "trips/[tripId]/transfers/[transferId]": {
    GET: { trip: summedTrip, transfer: fromMe, writes: false, build: () => ({}) },
    PATCH: { trip: summedTrip, transfer: toMe, writes: true, build: () => ({ body: { received: true } }) },
  },
  "trips/[tripId]/transfers/[transferId]/remind": {
    GET: { trip: summedTrip, transfer: toMe, writes: false, build: () => ({}) },
    POST: { trip: summedTrip, transfer: toMe, writes: true, build: () => ({}) },
  },
  // Reaches the slip service at most, which is off here.
  "trips/[tripId]/transfers/[transferId]/slip": {
    POST: { trip: summedTrip, transfer: fromMe, writes: false, build: () => ({ form: imageForm() }) },
  },
  lunch: { GET: { writes: false, build: () => ({}) } },
  "lunch/turn": { GET: { writes: false, build: () => ({}) } },
  "lunch/places": { POST: { writes: true, build: () => ({ body: { name: "Noodles" } }) } },
  "lunch/places/[placeId]": { DELETE: { place: ownPlace, writes: true, build: () => ({}) } },
  "lunch/rounds": {
    GET: { writes: false, build: () => ({}) },
    POST: { writes: true, build: () => ({ body: { people: [String(friend)], shops: ROUND_SHOPS } }) },
  },
  "lunch/rounds/[roundId]": {
    GET: { round: ownRound, writes: false, build: () => ({}) },
    DELETE: { round: ownRound, writes: true, build: () => ({}) },
  },
  "lunch/rounds/[roundId]/strike": {
    POST: { round: ownRound, writes: true, build: () => ({ body: { key: "osm:node/1" } }) },
    // Nothing struck yet: there is nothing to take back.
    DELETE: { round: ownRound, writes: false, build: () => ({}) },
  },
  "lunch/rounds/[roundId]/spin": { POST: { round: ownRound, writes: true, build: () => ({}) } },
  users: { GET: { writes: false, build: () => ({ url: "http://localhost/api/users?q=Fri" }) } },
};

function requestFor(method: Method, scenario: Scenario) {
  const { url, body, form } = scenario.build();
  const init: { method: string; body?: BodyInit } = { method };
  if (form) init.body = form;
  else if (body !== undefined) init.body = JSON.stringify(body);
  return new NextRequest(url ?? "http://localhost/api/x", init);
}

/** All (route, method, scenario) of the User class, found through the files on disk. */
async function userCalls() {
  const calls: Array<{ name: string; handler: Handler; scenario: Scenario; method: Method }> = [];
  for (const route of routesOf("user")) {
    const mod = await load(route);
    for (const method of METHODS) {
      const handler = mod[method];
      if (typeof handler !== "function") continue;
      const scenario = SCENARIOS[route]?.[method];
      expect(scenario, `no scenario for ${method} /api/${route}`).toBeDefined();
      calls.push({ name: `${method} /api/${route}`, handler, scenario: scenario!, method });
    }
  }
  return calls;
}

async function call(c: { handler: Handler; scenario: Scenario; method: Method }, session: unknown) {
  getServerSession.mockResolvedValueOnce(session);
  const res = await c.handler(requestFor(c.method, c.scenario), {
    params: Promise.resolve({ billId: String(c.scenario.bill ?? activeBill), tripId: String(c.scenario.trip), placeId: String(c.scenario.place), roundId: String(c.scenario.round), transferId: String(c.scenario.transfer) }),
  });
  const text = await res.text();
  let body: { error?: string; message?: string } = {};
  try {
    body = JSON.parse(text);
  } catch {
    // a non-JSON answer is a pass-through to a page or file; the status is what counts
  }
  return { status: res.status, body };
}

describe("the route classification", () => {
  it("classifies every route file under app/api, and names no route that is gone", () => {
    // A new route fails here until it is put in CLASSES as user, admin, auth-security or public.
    expect(Object.keys(CLASSES).sort()).toEqual(routesOnDisk);
  });

  it("has a scenario for every handler of a User route and none for a handler that is gone", async () => {
    const calls = await userCalls();
    const scenarios = Object.entries(SCENARIOS).flatMap(([r, byMethod]) => Object.keys(byMethod).map((m) => `${m} /api/${r}`));
    expect(calls.map((c) => c.name).sort()).toEqual(scenarios.sort());
    // 34 handlers today; fewer would mean the disk search is broken, not that routes went away.
    expect(calls.length).toBeGreaterThanOrEqual(34);
  });
});

describe("every User API", () => {
  it("refuses an Admin with 403 and the Thai message, and writes nothing", async () => {
    const before = await wholeDatabase();
    for (const c of await userCalls()) {
      const answer = await call(c, sessionAs("admin"));
      expect({ name: c.name, status: answer.status, error: answer.body.error }).toEqual({ name: c.name, status: 403, error: ADMIN_NOT_A_USER });
    }
    expect(await wholeDatabase()).toEqual(before);
  });

  it("shows an Admin refused by the slip check in the field the pay page reads", async () => {
    const slip = (await userCalls()).find((c) => c.name === "POST /api/bills/[billId]/slip-check")!;
    const answer = await call(slip, sessionAs("admin"));
    expect(answer.status).toBe(403);
    expect(answer.body.message).toBe(ADMIN_NOT_A_USER);
  });

  it("answers no session with 401 and writes nothing", async () => {
    const before = await wholeDatabase();
    for (const c of await userCalls()) {
      expect({ name: c.name, status: (await call(c, null)).status }).toEqual({ name: c.name, status: 401 });
    }
    expect(await wholeDatabase()).toEqual(before);
  });

  // One test per writing scenario: each reseeds the database, so a single loop
  // over all of them ran past the 5 s timeout under a full parallel run.
  const writing = Object.entries(SCENARIOS).flatMap(([route, byMethod]) =>
    Object.entries(byMethod)
      .filter(([, s]) => s!.writes)
      .map(([method, scenario]) => ({ name: `${method} /api/${route}`, route, method: method as Method, scenario: scenario! })),
  );
  it.each(writing)("lets a User through: $name writes for a User (so the Admin refusal above is a real refusal)", async ({ name, route, method, scenario }) => {
    const handler = (await load(route))[method];
    expect(handler, `no ${name} handler`).toBeTypeOf("function");
    await seed();
    const before = await wholeDatabase();
    const answer = await call({ handler: handler!, scenario, method }, sessionAs("user"));
    expect(answer.status, name).toBeLessThan(300);
    expect(await wholeDatabase(), `${name} wrote nothing for a User`).not.toEqual(before);
  });

  it("answers a User, and an account with no role field, as before on the read routes", async () => {
    const reads: Array<[string, Method]> = [
      ["bills", "GET"],
      ["friends/list", "GET"],
      ["friends/requests", "GET"],
      ["notifications", "GET"],
      ["notifications/settings", "GET"],
      ["account/profile", "GET"],
      ["line/status", "GET"],
      ["users", "GET"],
    ];
    const calls = await userCalls();
    for (const role of ["user", undefined]) {
      for (const [route, method] of reads) {
        const c = calls.find((x) => x.name === `${method} /api/${route}`)!;
        expect({ name: c.name, role, status: (await call(c, sessionAs(role))).status }).toEqual({ name: c.name, role, status: 200 });
      }
    }
  });
});

describe("auth/security routes, open to both roles", () => {
  const roles = ["user", "admin"] as const;

  it.each(roles)("change password works for a signed-in %s", async (role) => {
    await db().collection("users").updateOne({ _id: me }, { $set: { role } });
    const { POST } = (await load("account/change-password")) as { POST: Handler };
    getServerSession.mockResolvedValueOnce(sessionAs(role));
    const res = await POST(
      new NextRequest("http://localhost/api/account/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: PASSWORD, newPassword: "another horse 2" }),
      }),
      { params: Promise.resolve({}) },
    );
    expect(res.status).toBe(200);
    const stored = await db().collection("users").findOne({ _id: me });
    expect(await bcrypt.compare("another horse 2", String(stored?.password))).toBe(true);
  });

  it.each(roles)("sign out other devices works for a signed-in %s", async (role) => {
    await db().collection("users").updateOne({ _id: me }, { $set: { role } });
    const { POST } = (await load("account/sessions")) as { POST: Handler };
    getServerSession.mockResolvedValueOnce(sessionAs(role));
    const res = await POST(
      new NextRequest("http://localhost/api/account/sessions", { method: "POST", body: JSON.stringify({ currentPassword: PASSWORD }) }),
      { params: Promise.resolve({}) },
    );
    expect(res.status).toBe(200);
    expect((await db().collection("users").findOne({ _id: me }))?.sessionsRevokedAt).toBeInstanceOf(Date);
  });
});

describe("slip check by a Guest", () => {
  it("still works with a guest access token and no session", async () => {
    const token = "guest-token-for-the-test";
    await db().collection("guests").insertOne({ _id: guestId, name: "Guest" });
    await db().collection("bills").updateOne(
      { _id: activeBill },
      { $push: { participants: { _id: id(), kind: "guest", guestId, name: "Guest", amount: 10, paymentStatus: "unpaid" } } } as never,
    );
    await db().collection("guestaccesslinks").insertOne({
      guestId,
      billId: activeBill,
      tokenHash: hashToken(token),
      isActive: true,
      createdAt: new Date(),
    });
    const { POST } = (await load("bills/[billId]/slip-check")) as { POST: Handler };
    getServerSession.mockResolvedValue(null);
    const res = await POST(
      new NextRequest(`http://localhost/api/bills/${activeBill}/slip-check`, { method: "POST", body: imageForm({ guestAccessToken: token }) }),
      { params: Promise.resolve({ billId: String(activeBill) }) },
    );
    getServerSession.mockReset();
    // The guest-token path ran: the link was used.
    // The assertion is the 409 for the missing payout account: it comes after the guest checks (link, bill, row), which only the guest path reaches without a session.
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message?: string }).message).toContain("เจ้าของบิลยังไม่ได้ตั้งบัญชีรับเงิน");
    expect((await db().collection("guestaccesslinks").findOne({ tokenHash: hashToken(token) }))?.lastUsedAt).toBeInstanceOf(Date);
  });

  it("asks a caller with no token and no session to sign in, with the page's own message", async () => {
    const { POST } = (await load("bills/[billId]/slip-check")) as { POST: Handler };
    getServerSession.mockResolvedValueOnce(null);
    const res = await POST(
      new NextRequest(`http://localhost/api/bills/${activeBill}/slip-check`, { method: "POST", body: imageForm() }),
      { params: Promise.resolve({ billId: String(activeBill) }) },
    );
    expect(res.status).toBe(401);
    expect(((await res.json()) as { message?: string }).message).toBe("กรุณาเข้าสู่ระบบก่อนส่งสลิป");
  });
});
