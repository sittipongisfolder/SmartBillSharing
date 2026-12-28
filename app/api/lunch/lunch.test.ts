import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// "กินไหนดี" on the server (#170): the routes and the database are real; who is signed in is not.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/lineNotify", () => ({ pushToUserLine: async () => ({ ok: true }), pushToUserLineWithImage: async () => ({ ok: true }), isLineRecipient: async () => false }));
vi.mock("@/lib/cloudinary", async (original) => ({ ...(await original<object>()), destroyPicture: async () => undefined }));

import * as lunch from "@/app/api/lunch/route";
import * as places from "@/app/api/lunch/places/route";
import * as onePlace from "@/app/api/lunch/places/[placeId]/route";
import * as drafts from "@/app/api/bills/draft/route";
import * as publish from "@/app/api/bills/[billId]/publish/route";
import { eraseAccount } from "@/lib/eraseAccount";
import type { LunchView } from "@/lib/lunch/store";
import Bill from "@/models/bill";
import { buildPairKey } from "@/models/friendRelation";
import LunchPlace from "@/models/lunchPlace";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";

type Json = Record<string, unknown> & { error?: string };
type AnyRoute = (req: NextRequest, ctx: { params: Promise<never> }) => Promise<Response>;
const oid = () => new mongoose.Types.ObjectId();
const [A, B, ADMIN] = [oid(), oid(), oid()].map(String);
const NAMES: Record<string, string> = { [A]: "Ann", [B]: "Bob", [ADMIN]: "Root" };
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
  await db().collection("users").insertMany(
    Object.entries(NAMES).map(([id, name]) => ({ _id: new mongoose.Types.ObjectId(id), name, email: `${name}@example.com`, password: "x", role: id === ADMIN ? "admin" : "user", createdAt: new Date() })),
  );
  await db().collection("friendrelations").insertOne({ pairKey: buildPairKey(A, B), requesterId: new mongoose.Types.ObjectId(A), addresseeId: new mongoose.Types.ObjectId(B), status: "accepted" });
});

const view = async (as = A) => (await call(lunch.GET, as, {}, undefined, "GET")).body as unknown as LunchView;
const add = (as: string, body: object) => call(places.POST, as, {}, body);
const SHOP = { key: "osm:node/42", name: "Krua Pa Daeng", lat: 13.78, lon: 100.54 };
const DAY = 86_400_000;
/** An opened bill at a shop, `daysAgo` old, split between Ann and Bob. */
const billAt = (place: object | undefined, total: number, daysAgo: number, extra: object = {}) =>
  db().collection("bills").insertOne({
    title: "Lunch",
    place,
    totalPrice: total,
    stage: "active",
    billStatus: "unpaid",
    createdBy: new mongoose.Types.ObjectId(A),
    createdAt: new Date(Date.now() - daysAgo * DAY),
    participants: [A, B].map((id) => ({ _id: oid(), kind: "user", userId: new mongoose.Types.ObjectId(id), name: NAMES[id], amount: total / 2, paymentStatus: "unpaid" })),
    ...extra,
  });

describe("own shops", () => {
  it("are kept with a name and a Google Maps link, and are the owner's alone", async () => {
    const added = await add(A, { name: "  ลุง  หน้าปากซอย ", mapUrl: " https://maps.app.goo.gl/abc " });
    expect(added.status).toBe(201);
    const [mine] = (await view()).places;
    expect(mine).toMatchObject({ name: "ลุง หน้าปากซอย", own: true, mapUrl: "https://maps.app.goo.gl/abc" });
    expect(mine.key).toMatch(/^own:[a-f0-9]{24}$/);
    expect((await view(B)).places).toEqual([]);

    const placeId = mine.key.slice(4);
    expect((await call(onePlace.DELETE, B, { placeId }, undefined, "DELETE")).status).toBe(404);
    expect(await LunchPlace.countDocuments()).toBe(1);
    expect((await call(onePlace.DELETE, A, { placeId }, undefined, "DELETE")).status).toBe(200);
    expect((await call(onePlace.DELETE, A, { placeId: "x" }, undefined, "DELETE")).status).toBe(404);
    expect((await view()).places).toEqual([]);
  });

  it.each([
    ["no name", { name: "  " }, "ชื่อร้าน"],
    ["a link that is not a map", { name: "A", mapUrl: "https://evil.example/maps" }, "Google Maps"],
    ["a script as the link", { name: "A", mapUrl: "javascript:alert(1)" }, "Google Maps"],
  ])("are not added with %s", async (_what, body, reason) => {
    const refused = await add(A, body);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain(reason);
    expect(await LunchPlace.countDocuments()).toBe(0);
  });

  it("stop at 50", async () => {
    await LunchPlace.insertMany(Array.from({ length: 50 }, (_, i) => ({ ownerId: A, name: `Shop ${i}` })));
    expect((await add(A, { name: "One more" })).status).toBe(409);
    expect((await add(B, { name: "Bob's first" })).status).toBe(201);
  });

  it("stop at 50 also for requests sent together", async () => {
    await LunchPlace.insertMany(Array.from({ length: 48 }, (_, i) => ({ ownerId: A, name: `Shop ${i}` })));
    // One session for all: they run side by side.
    getServerSession.mockResolvedValue({ user: { id: A, name: "Ann", email: "Ann@example.com", role: "user" } });
    const sent = await Promise.all(Array.from({ length: 6 }, (_, i) => places.POST(new NextRequest("http://localhost/api/x", { method: "POST", body: JSON.stringify({ name: `Late ${i}` }) }))));
    expect(sent.every((res) => res.status === 201 || res.status === 409)).toBe(true);
    expect(await LunchPlace.countDocuments({ ownerId: A })).toBeLessThanOrEqual(50);
  });

  it("are not an Admin's to keep or read", async () => {
    expect([(await add(ADMIN, { name: "A" })).status, (await call(lunch.GET, ADMIN, {}, undefined, "GET")).status]).toEqual([403, 403]);
    expect(await LunchPlace.countDocuments()).toBe(0);
  });

  it("go with the account, and bills keep the shop's name", async () => {
    await add(A, { name: "Mine" });
    await billAt({ key: (await view()).places[0].key, name: "Mine" }, 200, 30, { billStatus: "paid" });
    await Bill.updateMany({}, { $set: { "participants.$[].paymentStatus": "paid" } });
    expect(await eraseAccount(A)).toMatchObject({ ok: true });
    expect(await LunchPlace.countDocuments()).toBe(0);
    expect((await Bill.findOne().lean())!.place).toMatchObject({ name: "Mine" });
  });
});

describe("the shop of a draft", () => {
  const draft = (place: unknown) => call(drafts.POST, A, {}, { splitType: "equal", title: "Krua Pa Daeng", participants: [{ kind: "user", userId: B, name: "Bob" }], place });

  it("is stored as cleaned, shown in the list of drafts, and kept when the bill is opened", async () => {
    const made = await draft({ ...SHOP, extra: "x", mapUrl: "https://evil.example" });
    expect(made.status).toBe(201);
    const billId = String((made.body.bill as { _id: string })._id);
    expect((await Bill.findById(billId).lean())!.place).toEqual(SHOP);
    expect(((await call(drafts.GET, A, {}, undefined, "GET")).body.drafts as Array<{ shop: string | null }>)[0].shop).toBe("Krua Pa Daeng");

    const opened = await call(publish.PATCH, A, { billId }, {
      title: "Krua Pa Daeng",
      splitType: "equal",
      totalPrice: 300,
      items: [{ items: "Food", price: 300 }],
      participants: [{ kind: "user", userId: A, name: "Ann", amount: 150 }, { kind: "user", userId: B, name: "Bob", amount: 150 }],
    }, "PATCH");
    expect(opened.status, opened.body.error).toBe(200);
    expect((await Bill.findById(billId).lean())!).toMatchObject({ stage: "active", place: SHOP });
  });

  it("is left out when it is not a shop, and the draft is still saved", async () => {
    const made = await draft({ key: "nope", name: "x" });
    expect(made.status).toBe(201);
    expect((await Bill.findOne().lean())!.place).toBeUndefined();
    expect(((await call(drafts.GET, A, {}, undefined, "GET")).body.drafts as Array<{ shop: string | null }>)[0].shop).toBeNull();
  });
});

describe("what earlier bills say", () => {
  it("counts opened bills the reader is on: visits, the average per person, the last date", async () => {
    await billAt(SHOP, 300, 30);
    await billAt(SHOP, 500.5, 10);
    await billAt(SHOP, 9999, 1, { stage: "draft" });
    await billAt(undefined, 100, 2);
    const { stats } = await view(B);
    expect(Object.keys(stats)).toEqual([SHOP.key]);
    // (150 + 250.25) / 2
    expect(stats[SHOP.key]).toMatchObject({ visits: 2, perPerson: 200.13 });
    expect(Date.now() - new Date(stats[SHOP.key].lastAt).getTime()).toBeLessThan(10 * DAY + 60_000);
  });

  it("says nothing of a bill the reader is not on", async () => {
    await billAt(SHOP, 300, 1, { participants: [{ _id: oid(), kind: "user", userId: new mongoose.Types.ObjectId(A), name: "Ann", amount: 300 }] });
    expect(await view(B)).toMatchObject({ stats: {}, recentKeys: [] });
    expect((await view(A)).stats[SHOP.key].visits).toBe(1);
  });

  it("names the shops of the last 7 days, a plan for today included", async () => {
    await billAt(SHOP, 300, 6.9);
    await billAt({ key: "osm:node/7", name: "Old" }, 300, 7.1);
    await billAt({ key: "osm:way/8", name: "Planned" }, 0, 0, { stage: "draft" });
    expect((await view()).recentKeys.sort()).toEqual(["osm:node/42", "osm:way/8"]);
  });

  it("keeps the plan of a friend to that friend until the bill is opened", async () => {
    // Ann's draft with Bob on it: Bob's lists do not show it, so his spin does not skip its shop.
    await billAt(SHOP, 0, 0, { stage: "draft" });
    expect((await view(B)).recentKeys).toEqual([]);
    expect((await view(A)).recentKeys).toEqual([SHOP.key]);
    await Bill.updateMany({}, { $set: { stage: "active" } });
    expect((await view(B)).recentKeys).toEqual([SHOP.key]);
  });
});
