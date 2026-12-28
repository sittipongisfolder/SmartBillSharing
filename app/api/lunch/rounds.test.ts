import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// A shared round of "กินไหนดี" (#179): the routes, the store and the database are real; who is signed in and LINE are not.
const { getServerSession, line } = vi.hoisted(() => ({ getServerSession: vi.fn(), line: vi.fn(async () => ({ ok: true })) }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/lineNotify", () => ({ pushToUserLine: line, pushToUserLineWithImage: line, isLineRecipient: async () => true }));
vi.mock("@/lib/cloudinary", async (original) => ({ ...(await original<object>()), destroyPicture: async () => undefined }));

import * as rounds from "@/app/api/lunch/rounds/route";
import * as oneRound from "@/app/api/lunch/rounds/[roundId]/route";
import * as strikeRoute from "@/app/api/lunch/rounds/[roundId]/strike/route";
import * as spinRoute from "@/app/api/lunch/rounds/[roundId]/spin/route";
import { eraseAccount } from "@/lib/eraseAccount";
import * as store from "@/lib/lunch/rounds";
import type { RoundSummary, RoundView } from "@/lib/lunch/rounds";
import { buildPairKey } from "@/models/friendRelation";
import LunchRound from "@/models/lunchRound";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";

type Json = Record<string, unknown> & { error?: string };
type AnyRoute = (req: NextRequest, ctx: { params: Promise<never> }) => Promise<Response>;
const oid = () => new mongoose.Types.ObjectId();
// Ann makes rounds; Bob and Cat are her friends; Dan is nobody's.
const [A, B, C, D, ADMIN] = [oid(), oid(), oid(), oid(), oid()].map(String);
const NAMES: Record<string, string> = { [A]: "Ann", [B]: "Bob", [C]: "Cat", [D]: "Dan", [ADMIN]: "Root" };
const db = () => mongoose.connection.db!;

async function call(route: unknown, as: string, params: object = {}, body?: unknown, method = "POST"): Promise<{ status: number; body: Json }> {
  getServerSession.mockResolvedValue({ user: { id: as, name: NAMES[as], email: `${NAMES[as]}@example.com`, role: as === ADMIN ? "admin" : "user" } });
  const res = await (route as AnyRoute)(new NextRequest("http://localhost/api/x", body === undefined ? { method } : { method, body: JSON.stringify(body) }), { params: Promise.resolve(params as never) });
  return { status: res.status, body: (await res.json()) as Json };
}

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  await clearTestMongo();
  line.mockClear();
  await db().collection("users").insertMany(
    Object.entries(NAMES).map(([id, name]) => ({ _id: new mongoose.Types.ObjectId(id), name, email: `${name}@example.com`, password: "x", role: id === ADMIN ? "admin" : "user", createdAt: new Date() })),
  );
  await db().collection("friendrelations").insertMany(
    [B, C, ADMIN].map((id) => ({ pairKey: buildPairKey(A, id), requesterId: new mongoose.Types.ObjectId(A), addresseeId: new mongoose.Types.ObjectId(id), status: "accepted" })),
  );
});

const shop = (n: number, extra: object = {}) => ({ key: `osm:node/${n}`, name: `Shop ${n}`, lat: 13.78, lon: 100.54, distanceM: n * 100, kind: "อาหารไทย", ...extra });
const SHOPS = [1, 2, 3, 4].map((n) => shop(n));
const make = (as = A, people = [B, C], shops: unknown[] = SHOPS) => call(rounds.POST, as, {}, { people, shops });
const made = async (people = [B, C], shops: unknown[] = SHOPS) => {
  const res = await make(A, people, shops);
  expect(res.status, res.body.error).toBe(201);
  return String(res.body.roundId);
};
const view = async (roundId: string, as = A) => (await call(oneRound.GET, as, { roundId }, undefined, "GET")).body.round as RoundView;
const strike = (roundId: string, as: string, n: number) => call(strikeRoute.POST, as, { roundId }, { key: `osm:node/${n}` });
const spin = (roundId: string, as = A) => call(spinRoute.POST, as, { roundId });
const notices = (userId: string) => db().collection("notifications").find({ userId: new mongoose.Types.ObjectId(userId) }).toArray();
const stored = () => LunchRound.countDocuments();

describe("making a round", () => {
  it("holds the maker, the friends and the shops for 24 hours, and tells the friends in the app only", async () => {
    const before = Date.now();
    const roundId = await made();
    const round = await view(roundId, B);
    expect(round).toMatchObject({ mine: false, makerName: "Ann", myStrike: null, results: [] });
    expect(round.people.map((p) => p.name)).toEqual(["Ann", "Bob", "Cat"]);
    expect(round.shops.map((s) => [s.key, s.name, s.kind, s.struckBy])).toEqual(SHOPS.map((s) => [s.key, s.name, s.kind, []]));
    const life = new Date(round.expiresAt).getTime() - before;
    expect(life).toBeGreaterThan(24 * 3_600_000 - 1000);
    expect(life).toBeLessThan(24 * 3_600_000 + 60_000);

    for (const friend of [B, C]) {
      expect(await notices(friend)).toMatchObject([{ type: "LUNCH_ROUND", title: "ชวนเลือกร้าน", href: `/lunch/rounds/${roundId}` }]);
    }
    expect(await notices(A)).toHaveLength(0);
    expect(line).not.toHaveBeenCalled();
  });

  it("is deleted by the database at its expiry", async () => {
    await made();
    const index = (await LunchRound.collection.indexes()).find((i) => i.key.expiresAt === 1);
    expect(index?.expireAfterSeconds).toBe(0);
  });

  it.each([
    ["nobody else", { people: [] }, "อย่างน้อย 1 คน"],
    ["only the maker", { people: [A] }, "อย่างน้อย 1 คน"],
    ["a stranger", { people: [B, D] }, "เฉพาะเพื่อน"],
    ["an Admin, friend or not", { people: [ADMIN] }, "เฉพาะเพื่อน"],
    ["one shop", { shops: [shop(1)] }, "อย่างน้อย 2 ร้าน"],
    ["the same shop twice", { shops: [shop(1), shop(1)] }, "อย่างน้อย 2 ร้าน"],
    ["nine shops", { shops: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => shop(n)) }, "ไม่เกิน 8 ร้าน"],
    ["things that are no shops", { shops: [{ key: "x", name: "y" }, { name: "z" }, null] }, "อย่างน้อย 2 ร้าน"],
  ])("refuses %s, and nothing is stored or told", async (_what, change, reason) => {
    const res = await call(rounds.POST, A, {}, { people: [B], shops: SHOPS, ...change });
    expect([res.status, res.body.error]).toEqual([400, expect.stringContaining(reason)]);
    expect(await stored()).toBe(0);
    expect(await notices(B)).toHaveLength(0);
  });

  it("keeps no distance: a few of them beside the shops' positions are where the maker stands", async () => {
    const roundId = await made();
    const row = (await db().collection("lunchrounds").findOne({ _id: new mongoose.Types.ObjectId(roundId) }))!;
    expect(JSON.stringify(row)).not.toContain("distance");
    expect(JSON.stringify(await view(roundId, B))).not.toContain("distance");
  });

  it("takes at most 20 friends, asked before anybody is looked up", async () => {
    const res = await make(A, Array.from({ length: 21 }, () => String(oid())));
    expect([res.status, res.body.error]).toEqual([400, expect.stringContaining("ไม่เกิน 20 คน")]);
    expect(await stored()).toBe(0);
  });

  it("stops at 20 rounds a day, deleted ones counted, so a friend's bell cannot be filled", async () => {
    for (let i = 0; i < 20; i += 1) {
      const roundId = await made([B]);
      expect((await call(oneRound.DELETE, A, { roundId }, undefined, "DELETE")).status).toBe(200);
    }
    const res = await make(A, [B]);
    expect([res.status, res.body.error]).toEqual([429, expect.stringContaining("20 รอบ")]);
    expect(await stored()).toBe(0);
    // Cat's day is her own.
    await db().collection("friendrelations").insertOne({ pairKey: buildPairKey(C, B), requesterId: new mongoose.Types.ObjectId(C), addresseeId: new mongoose.Types.ObjectId(B), status: "accepted" });
    expect((await make(C, [B])).status).toBe(201);
  });

  it("is taken back when a friend's account is erased while it is made", async () => {
    const real = LunchRound.create.bind(LunchRound);
    const spy = vi.spyOn(LunchRound, "create").mockImplementationOnce((async (doc: never) => {
      const row = await real(doc);
      await db().collection("users").updateOne({ _id: new mongoose.Types.ObjectId(B) }, { $set: { deletedAt: new Date() } });
      return row;
    }) as never);
    const res = await make(A, [B]);
    spy.mockRestore();
    expect(res.status).toBe(400);
    expect(await stored()).toBe(0);
    expect(await notices(B)).toHaveLength(0);
  });

  it("stores of a shop only what a shop is", async () => {
    const roundId = await made([B], [shop(1, { mapUrl: "https://evil.example/x", distanceM: -5, kind: "k".repeat(90), html: "<script>", own: true }), { key: `own:${"a".repeat(24)}`, name: "  ครัว   ป้า ", mapUrl: "https://maps.app.goo.gl/abc" }]);
    const row = (await LunchRound.findById(roundId).lean())!;
    expect(row.shops).toEqual([
      { key: "osm:node/1", name: "Shop 1", lat: 13.78, lon: 100.54, kind: "k".repeat(40) },
      { key: `own:${"a".repeat(24)}`, name: "ครัว ป้า", mapUrl: "https://maps.app.goo.gl/abc", own: true },
    ]);
  });

  it("is not an Admin's to make, and stops at five open rounds, also for requests sent together", async () => {
    expect((await make(ADMIN, [A])).status).toBe(403);
    for (let i = 0; i < 3; i += 1) await made([B]);
    getServerSession.mockResolvedValue({ user: { id: A, name: "Ann", email: "Ann@example.com", role: "user" } });
    const sent = await Promise.all([1, 2, 3, 4, 5].map(() => rounds.POST(new NextRequest("http://localhost/api/x", { method: "POST", body: JSON.stringify({ people: [B], shops: SHOPS }) }))));
    expect(sent.every((res) => res.status === 201 || res.status === 409)).toBe(true);
    expect(await stored()).toBeLessThanOrEqual(5);
    // A round past its time is no longer one of the five.
    await LunchRound.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await make(A, [B])).status).toBe(201);
  });
});

describe("who reaches a round", () => {
  it("is the people on it, while it lives", async () => {
    const roundId = await made([B]);
    for (const outsider of [C, D]) {
      expect((await call(oneRound.GET, outsider, { roundId }, undefined, "GET")).status).toBe(404);
      expect((await strike(roundId, outsider, 1)).status).toBe(404);
      expect((await call(strikeRoute.DELETE, outsider, { roundId }, undefined, "DELETE")).status).toBe(404);
      expect((await spin(roundId, outsider)).status).toBe(404);
      expect((await call(oneRound.DELETE, outsider, { roundId }, undefined, "DELETE")).status).toBe(404);
    }
    expect((await call(oneRound.GET, ADMIN, { roundId }, undefined, "GET")).status).toBe(403);
    expect((await call(oneRound.GET, A, { roundId: "nope" }, undefined, "GET")).status).toBe(404);
    expect(await LunchRound.findById(roundId).lean()).toMatchObject({ strikes: [], results: [] });

    const list = async (as: string) => (await call(rounds.GET, as, {}, undefined, "GET")).body.rounds as RoundSummary[];
    expect(await list(B)).toMatchObject([{ _id: roundId, mine: false, makerName: "Ann", shops: 4, struck: 0, result: null }]);
    expect(await list(C)).toEqual([]);

    // Past its time it is gone for everyone, before the database has removed it.
    await LunchRound.updateOne({ _id: roundId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await call(oneRound.GET, A, { roundId }, undefined, "GET")).status).toBe(404);
    expect((await strike(roundId, B, 1)).status).toBe(404);
    expect((await spin(roundId)).status).toBe(404);
    expect(await list(B)).toEqual([]);
    expect(await LunchRound.findById(roundId).lean()).toMatchObject({ strikes: [], results: [] });
  });

  it("only the maker deletes it", async () => {
    const roundId = await made([B]);
    expect((await call(oneRound.DELETE, B, { roundId }, undefined, "DELETE")).status).toBe(404);
    expect(await stored()).toBe(1);
    expect(await notices(B)).toHaveLength(1);
    expect((await call(oneRound.DELETE, A, { roundId }, undefined, "DELETE")).status).toBe(200);
    expect(await stored()).toBe(0);
    // The invitation led to the round: it goes with it.
    expect(await notices(B)).toHaveLength(0);
  });

  it("is not changed once its time is over, also when it was read just before", async () => {
    const roundId = await made([B]);
    const read = await LunchRound.findById(roundId).lean();
    await LunchRound.updateOne({ _id: roundId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    for (const act of [() => store.strike(roundId, B, "osm:node/1"), () => store.spin(roundId, A)]) {
      const spy = vi.spyOn(LunchRound, "findOne").mockReturnValueOnce({ lean: async () => read } as never);
      expect(await act()).toMatchObject({ ok: false, status: 409 });
      spy.mockRestore();
    }
    expect(await LunchRound.findById(roundId).lean()).toMatchObject({ strikes: [], results: [] });
  });
});

describe("striking a shop", () => {
  it("is one per person, shown to everyone, and can be taken back", async () => {
    const roundId = await made();
    expect((await strike(roundId, B, 2)).status).toBe(200);
    expect((await strike(roundId, B, 3)).status).toBe(409);
    expect((await strike(roundId, C, 2)).status).toBe(200);
    expect((await strike(roundId, A, 99)).status).toBe(400);
    const seen = await view(roundId, C);
    expect(seen.myStrike).toBe("osm:node/2");
    expect(seen.shops.map((s) => s.struckBy.length)).toEqual([0, 2, 0, 0]);
    expect(seen.shops[1].struckBy.sort()).toEqual([B, C].sort());

    expect((await call(strikeRoute.DELETE, B, { roundId }, undefined, "DELETE")).status).toBe(200);
    expect((await call(strikeRoute.DELETE, B, { roundId }, undefined, "DELETE")).status).toBe(200);
    expect((await strike(roundId, B, 3)).status).toBe(200);
    expect((await view(roundId)).shops.map((s) => s.struckBy)).toEqual([[], [C], [B], []]);
  });

  it("never takes the last shop, also when two people strike at once", async () => {
    const roundId = await made([B, C], [shop(1), shop(2), shop(3)]);
    expect((await strike(roundId, A, 1)).status).toBe(200);
    // Two shops left, two people: both read the round before either wrote.
    const real = LunchRound.updateOne.bind(LunchRound);
    let held: (() => void) | null = null;
    const both = new Promise<void>((go) => (held = go));
    let waiting = 0;
    const spy = vi.spyOn(LunchRound, "updateOne").mockImplementation(((...args: Parameters<typeof real>) => {
      waiting += 1;
      if (waiting === 2) held!();
      return { then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => both.then(() => real(...args)).then(ok, no) };
    }) as never);
    const [byB, byC] = await Promise.all([store.strike(roundId, B, "osm:node/2"), store.strike(roundId, C, "osm:node/3")]);
    spy.mockRestore();
    expect([byB.ok, byC.ok].filter(Boolean)).toHaveLength(1);
    const left = (await view(roundId)).shops.filter((s) => s.struckBy.length === 0);
    expect(left).toHaveLength(1);
    // The one who lost asks again, and is told why not.
    const again = await strike(roundId, byB.ok ? C : B, byB.ok ? 3 : 2);
    expect([again.status, again.body.error]).toEqual([409, expect.stringContaining("ร้านสุดท้าย")]);
    // The shop already struck can take a second strike: it removes nothing more.
    expect((await strike(roundId, byB.ok ? C : B, 1)).status).toBe(200);
  });
});

describe("the spin", () => {
  it("is the maker's, draws among the shops nobody struck, and tells the others once", async () => {
    const roundId = await made();
    await strike(roundId, B, 1);
    await strike(roundId, C, 2);
    await db().collection("notifications").deleteMany({});
    expect((await spin(roundId, B)).status).toBe(403);
    expect((await view(roundId)).results).toEqual([]);

    const first = await spin(roundId);
    expect(first.status).toBe(200);
    expect(["osm:node/3", "osm:node/4"]).toContain(first.body.key);
    const second = await spin(roundId);
    // The other shop that is left, not the same one again.
    expect([first.body.key, second.body.key].sort()).toEqual(["osm:node/3", "osm:node/4"]);
    const third = await spin(roundId);
    expect(third.body.key).toBe(first.body.key);
    expect((await view(roundId, C)).results).toEqual([first.body.key, second.body.key, third.body.key]);

    // Told once, and without the shop: a notice outlives the round's 24 hours.
    for (const friend of [B, C]) {
      const told = await notices(friend);
      expect(told).toMatchObject([{ type: "LUNCH_ROUND", title: "ได้ร้านแล้ว", href: `/lunch/rounds/${roundId}` }]);
      expect(told[0].message).not.toMatch(/Shop \d/);
    }
    expect(await notices(A)).toHaveLength(0);
    expect(line).not.toHaveBeenCalled();
  });

  it("closes the striking, and with one shop left cannot be asked twice", async () => {
    const roundId = await made([B], [shop(1), shop(2)]);
    await strike(roundId, B, 1);
    expect((await spin(roundId)).body.key).toBe("osm:node/2");
    expect((await spin(roundId)).status).toBe(409);
    expect((await strike(roundId, A, 2)).status).toBe(409);
    expect((await call(strikeRoute.DELETE, B, { roundId }, undefined, "DELETE")).status).toBe(409);
    expect((await view(roundId)).shops.map((s) => s.struckBy)).toEqual([[B], []]);
  });

  it("uses the draw it is given over what is left", async () => {
    const roundId = await made([B]);
    await strike(roundId, B, 1);
    const drawn: number[] = [];
    const spun = await store.spin(roundId, A, (n) => (drawn.push(n), n - 1));
    expect(spun).toEqual({ ok: true, key: "osm:node/4" });
    expect(drawn).toEqual([3]);
  });
});

describe("an erased account", () => {
  it("takes its rounds with it and leaves the rounds of others", async () => {
    const mine = await made([B]);
    await db().collection("friendrelations").insertOne({ pairKey: buildPairKey(B, C), requesterId: new mongoose.Types.ObjectId(B), addresseeId: new mongoose.Types.ObjectId(C), status: "accepted" });
    const bobs = String((await make(B, [A, C])).body.roundId);
    await strike(bobs, A, 1);
    await strike(bobs, C, 2);

    expect(await notices(B)).toHaveLength(1);
    expect(await eraseAccount(A)).toMatchObject({ ok: true });
    expect(await LunchRound.findById(mine).lean()).toBeNull();
    // Ann's invitation named her: it left Bob's bell with her round.
    expect(await notices(B)).toHaveLength(0);
    const left = (await LunchRound.findById(bobs).lean())!;
    expect(left.people.map(String)).toEqual([B, C]);
    expect(left.strikes.map((s) => [String(s.userId), s.key])).toEqual([[C, "osm:node/2"]]);
  });
});
