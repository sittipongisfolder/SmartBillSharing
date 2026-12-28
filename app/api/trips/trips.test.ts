import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// The routes, the store and the database are real; who is signed in, LINE,
// SlipOK and Cloudinary are not.
const { getServerSession, line, slip, pictures, dropped } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  line: vi.fn<(to: string, text: string) => Promise<{ ok: true }>>(async () => ({ ok: true })),
  slip: { upload: null as null | (() => Promise<unknown>), now: {} as object, during: null as null | (() => Promise<unknown>) },
  pictures: [] as string[],
  dropped: [] as string[],
}));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/lineNotify", () => ({ pushToUserLine: line, pushToUserLineWithImage: line }));
vi.mock("@/lib/slipCheck", async (original) => ({
  ...(await original<typeof import("@/lib/slipCheck")>()),
  slipokCheckSlip: async () => {
    await slip.during?.();
    return slip.now;
  },
  uploadSlipToCloudinary: async ({ folder, name }: { folder: string; name: string }) => {
    await slip.upload?.();
    pictures.push(name);
    return { imageUrl: `https://res.cloudinary.com/x/image/upload/v1/smartbill/slips/${folder}/${name}.jpg`, publicId: `smartbill/slips/${folder}/${name}` };
  },
}));
vi.mock("@/lib/cloudinary", async (original) => ({ ...(await original<object>()), destroyPicture: async () => undefined, deleteByPublicId: async (id: string) => void dropped.push(id) }));

import * as trips from "@/app/api/trips/route";
import * as tripRoute from "@/app/api/trips/[tripId]/route";
import * as tripBills from "@/app/api/trips/[tripId]/bills/route";
import * as summary from "@/app/api/trips/[tripId]/summary/route";
import * as transferRoute from "@/app/api/trips/[tripId]/transfers/[transferId]/route";
import * as slipRoute from "@/app/api/trips/[tripId]/transfers/[transferId]/slip/route";
import * as remindRoute from "@/app/api/trips/[tripId]/transfers/[transferId]/remind/route";
import * as bills from "@/app/api/bills/route";
import * as drafts from "@/app/api/bills/draft/route";
import * as publish from "@/app/api/bills/[billId]/publish/route";
import * as billRoute from "@/app/api/bills/[billId]/route";
import * as participants from "@/app/api/bills/[billId]/participants/route";
import * as billSlip from "@/app/api/bills/[billId]/slip-check/route";
import * as billRemind from "@/app/api/bills/[billId]/remind/route";
import * as invite from "@/app/api/bills/[billId]/invite/route";
import * as adminBill from "@/app/api/admin/bills/[billId]/route";
import * as adminTransfer from "@/app/api/admin/trips/[tripId]/transfers/[transferId]/route";
import * as overview from "@/app/api/admin/overview/route";
import * as cron from "@/app/api/cron/daily-unpaid-summary/route";
import { eraseAccount } from "@/lib/eraseAccount";
import type { TripView } from "@/lib/client/trip";
import * as store from "@/lib/trip/store";
import { buildPairKey } from "@/models/friendRelation";
import Bill from "@/models/bill";
import SlipReference from "@/models/slipReference";
import Trip from "@/models/trip";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";

type Json = Record<string, unknown> & { error?: string; message?: string };
type AnyRoute = (req: NextRequest, ctx: { params: Promise<never> }) => Promise<Response>;
const oid = () => new mongoose.Types.ObjectId();
// A made the trip; B and C are A's friends, not each other's; D is nobody's.
const [A, B, C, D, ADMIN] = [oid(), oid(), oid(), oid(), oid()].map(String);
const NAMES: Record<string, string> = { [A]: "Ann", [B]: "Bob", [C]: "Cat", [D]: "Dan", [ADMIN]: "Root" };
const db = () => mongoose.connection.db!;

async function call(route: unknown, as: string, params: object = {}, body?: unknown, method = "POST"): Promise<{ status: number; body: Json }> {
  getServerSession.mockResolvedValue({ user: { id: as, name: NAMES[as], email: `${NAMES[as]}@example.com`, role: as === ADMIN ? "admin" : "user" } });
  const init = body === undefined ? { method } : { method, body: body instanceof FormData ? body : JSON.stringify(body) };
  const res = await (route as AnyRoute)(new NextRequest("http://localhost/api/x", init), { params: Promise.resolve(params as never) });
  return { status: res.status, body: (await res.json()) as Json };
}

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  await clearTestMongo();
  line.mockClear();
  pictures.length = 0;
  dropped.length = 0;
  slip.now = {};
  slip.during = null;
  slip.upload = null;
  await db().collection("users").insertMany(
    Object.entries(NAMES).map(([id, name]) => ({
      _id: new mongoose.Types.ObjectId(id),
      name,
      email: `${name}@example.com`,
      password: "x",
      role: id === ADMIN ? "admin" : "user",
      bankAccountNumber: "1234567890",
      createdAt: new Date(),
    })),
  );
  await db().collection("friendrelations").insertMany(
    [B, C].map((id) => ({ pairKey: buildPairKey(A, id), requesterId: new mongoose.Types.ObjectId(A), addresseeId: new mongoose.Types.ObjectId(id), status: "accepted" })),
  );
});

const makeTrip = async (people = [B, C]) => String((await call(trips.POST, A, {}, { name: "เขาใหญ่", people })).body.tripId);
const billBody = (total: number, people: string[], extra: object = {}) => ({
  title: `Bill ${total}`,
  splitType: "equal",
  items: [{ items: "x", price: total }],
  totalPrice: total,
  participants: people.map((userId) => ({ userId, name: NAMES[userId], amount: total / people.length })),
  ...extra,
});
async function makeBill(owner: string, total: number, people: string[], tripId?: string): Promise<string> {
  const made = await call(bills.POST, owner, {}, billBody(total, people, tripId ? { tripId } : {}));
  expect(made.status, made.body.error).toBe(201);
  return String((made.body.bill as { _id: string })._id);
}
const view = async (tripId: string, as = A) => (await call(tripRoute.GET, as, { tripId }, undefined, "GET")).body.trip as TripView;
const sumUp = async (tripId: string, as = A) => {
  const { transfers } = await view(tripId, as);
  return call(summary.POST, as, { tripId }, { transfers: transfers.map(({ from, to, amount }) => ({ from, to, amount })) });
};
/** Ann paid 3,000 and Bob 900, each for all three: Cat sends Ann 1,300 and Bob sends her 400. */
async function madeTrip() {
  const tripId = await makeTrip();
  const hotel = await makeBill(A, 3000, [A, B, C], tripId);
  const dinner = await makeBill(B, 900, [A, B, C], tripId);
  return { tripId, hotel, dinner };
}
async function summedTrip() {
  const made = await madeTrip();
  expect((await sumUp(made.tripId)).status).toBe(200);
  const { transfers } = await view(made.tripId);
  return { ...made, fromC: transfers.find((t) => t.from === C)!._id, fromB: transfers.find((t) => t.from === B)!._id };
}
const notices = (userId: string, type?: string) => db().collection("notifications").find({ userId: new mongoose.Types.ObjectId(userId), ...(type ? { type } : {}) }).toArray();
const slipForm = () => {
  const form = new FormData();
  form.set("file", new File([new Uint8Array([1, 2, 3])], "slip.png", { type: "image/png" }));
  return form;
};
const goodSlip = (amount: number, transRef = "REF1", extra: object = {}) => ({ ok: true, message: "", transRef, amount, transTimestamp: new Date().toISOString(), receiverAccount: "xxx-x-x4567-x".replace("4567", "6789"), ...extra });

describe("a trip and its people", () => {
  it("is made with friends, the maker on it, and tells each of them once, by LINE too", async () => {
    const tripId = await makeTrip();
    const trip = await view(tripId);
    expect(trip.people.map((p) => p.name).sort()).toEqual(["Ann", "Bob", "Cat"]);
    expect([await notices(A), await notices(B), await notices(C)].map((n) => n.length)).toEqual([0, 1, 1]);
    expect(line.mock.calls.map(([to]) => to).sort()).toEqual([B, C].sort());
    // Taken off and put back: not told again.
    await call(tripRoute.PATCH, A, { tripId }, { remove: B }, "PATCH");
    await call(tripRoute.PATCH, A, { tripId }, { add: [B] }, "PATCH");
    expect(await notices(B)).toHaveLength(1);
  });

  it("takes no stranger, and no name is no trip", async () => {
    expect((await call(trips.POST, A, {}, { name: "x", people: [D] })).status).toBe(400);
    expect((await call(trips.POST, A, {}, { name: "  ", people: [B] })).status).toBe(400);
    expect(await Trip.countDocuments()).toBe(0);
    const tripId = await makeTrip();
    expect((await call(tripRoute.PATCH, A, { tripId }, { add: [D] }, "PATCH")).status).toBe(400);
    expect((await view(tripId)).people).toHaveLength(3);
  });

  it("does not exist for anyone who is not on it", async () => {
    const { tripId, hotel } = await madeTrip();
    expect((await call(tripRoute.GET, D, { tripId }, undefined, "GET")).status).toBe(404);
    expect((await call(trips.GET, D, {}, undefined, "GET")).body.trips).toEqual([]);
    expect((await call(tripRoute.PATCH, D, { tripId }, { name: "Mine" }, "PATCH")).status).toBe(404);
    expect((await call(billRoute.GET, D, { billId: hotel }, undefined, "GET")).status).toBe(403);
    expect((await view(tripId)).name).toBe("เขาใหญ่");
  });

  it("only the maker manages it; the others can leave, the maker cannot", async () => {
    const tripId = await makeTrip();
    expect((await call(tripRoute.PATCH, B, { tripId }, { name: "Mine" }, "PATCH")).status).toBe(403);
    expect((await call(tripRoute.PATCH, B, { tripId }, { remove: C }, "PATCH")).status).toBe(403);
    expect((await call(tripRoute.DELETE, B, { tripId }, undefined, "DELETE")).status).toBe(403);
    expect((await call(tripRoute.PATCH, A, { tripId }, { remove: A }, "PATCH")).status).toBe(409);
    expect((await call(tripRoute.PATCH, B, { tripId }, { remove: B }, "PATCH")).status).toBe(200);
    expect((await view(tripId)).people.map((p) => p.userId)).not.toContain(B);
  });

  it("a person on a bill stays, and a trip with a bill is not deleted", async () => {
    const { tripId, hotel, dinner } = await madeTrip();
    expect((await call(tripRoute.PATCH, C, { tripId }, { remove: C }, "PATCH")).status).toBe(409);
    expect((await call(tripRoute.PATCH, A, { tripId }, { remove: B }, "PATCH")).status).toBe(409);
    expect((await call(tripRoute.DELETE, A, { tripId }, undefined, "DELETE")).status).toBe(409);
    await call(billRoute.DELETE, A, { billId: hotel }, undefined, "DELETE");
    await call(billRoute.DELETE, B, { billId: dinner }, undefined, "DELETE");
    expect((await call(tripRoute.DELETE, A, { tripId }, undefined, "DELETE")).status).toBe(200);
    expect(await Trip.countDocuments()).toBe(0);
  });
});

describe("bills on a trip", () => {
  it("hold the people of the trip, friends or not, and nobody else", async () => {
    const tripId = await makeTrip();
    // Bob and Cat are no friends.
    await makeBill(B, 300, [B, C], tripId);
    const withStranger = await call(bills.POST, A, {}, billBody(300, [A, D], { tripId }));
    expect(withStranger.status).toBe(400);
    expect((await call(bills.POST, D, {}, billBody(300, [D, A], { tripId }))).status).toBe(404);
    expect(await Bill.countDocuments()).toBe(1);
  });

  it("show the running figures of the spec's example", async () => {
    const { tripId } = await madeTrip();
    const trip = await view(tripId, C);
    expect(trip.money).toEqual(
      expect.arrayContaining([
        { userId: A, paid: 3000, share: 1300, net: 1700 },
        { userId: B, paid: 900, share: 1300, net: -400 },
        { userId: C, paid: 0, share: 1300, net: -1300 },
      ]),
    );
    expect(trip.withoutTrip).toBe(4);
    expect(((await call(trips.GET, B, {}, undefined, "GET")).body.trips as Array<{ net: number }>)[0].net).toBe(-400);
  });

  it("tell of a new bill in the app only", async () => {
    const tripId = await makeTrip();
    line.mockClear();
    await makeBill(A, 300, [A, B], tripId);
    expect(line).not.toHaveBeenCalled();
    expect(await notices(B, "TRIP_UPDATED")).toHaveLength(1);
    expect(await notices(A)).toHaveLength(0);
  });

  it("join when everyone is on the trip and nobody has paid, else the reason is said", async () => {
    const tripId = await makeTrip([B]);
    const fits = await makeBill(A, 200, [A, B]);
    const outside = await makeBill(A, 210, [A, C]);
    const paid = await makeBill(A, 220, [A, B]);
    await call(participants.PATCH, A, { billId: paid }, { userId: B, paymentStatus: "paid" }, "PATCH");
    // One of two paid, so the bill is still open.
    const partly = await makeBill(A, 300, [A, B, C]);
    await call(participants.PATCH, A, { billId: partly }, { userId: B, paymentStatus: "paid" }, "PATCH");
    const join = (billId: string, as = A) => call(tripBills.POST, as, { tripId }, { billId });

    const offered = (await call(tripBills.GET, A, { tripId }, undefined, "GET")).body.bills as Array<{ _id: string; why: string | null }>;
    expect(offered.find((b) => b._id === fits)?.why).toBeNull();
    expect(offered.find((b) => b._id === outside)?.why).toContain("ไม่ได้อยู่ในทริป");
    expect((await join(outside)).body.error).toContain("ไม่ได้อยู่ในทริป");
    expect((await join(paid)).body.error).toContain("จ่ายบิลนี้แล้ว");
    expect((await join(partly)).status).toBe(409);
    expect((await join(fits, B)).status).toBe(404); // not Bob's bill
    expect((await join(fits)).status).toBe(200);
    expect((await join(fits)).body.error).toContain("อยู่ในทริปแล้ว");
    expect((await view(tripId)).bills.map((b) => b._id)).toEqual([fits]);

    expect((await call(tripBills.DELETE, B, { tripId }, { billId: fits }, "DELETE")).status).toBe(404);
    expect((await call(tripBills.DELETE, A, { tripId }, { billId: fits }, "DELETE")).status).toBe(200);
    expect((await call(participants.PATCH, A, { billId: fits }, { userId: B, paymentStatus: "paid" }, "PATCH")).status).toBe(200);
  });

  it("do not join with a Guest on them", async () => {
    const tripId = await makeTrip();
    const billId = await makeBill(A, 200, [A, B]);
    await Bill.updateOne({ _id: billId }, { $push: { participants: { kind: "guest", guestId: oid(), name: "G", amount: 0, paymentStatus: "paid" } } });
    expect((await call(tripBills.POST, A, { tripId }, { billId })).body.error).toContain("Guest");
  });

  it("are edited by their Owner, but take no person from outside the trip", async () => {
    const { tripId, hotel } = await madeTrip();
    const edit = (people: string[]) => call(billRoute.PATCH, A, { billId: hotel }, billBody(3000, people), "PATCH");
    // Dan becomes Ann's friend: still not on the trip.
    await db().collection("friendrelations").insertOne({ pairKey: buildPairKey(A, D), requesterId: new mongoose.Types.ObjectId(A), addresseeId: new mongoose.Types.ObjectId(D), status: "accepted" });
    expect((await edit([A, B, D])).status).toBe(400);
    line.mockClear();
    expect((await edit([A, B])).status).toBe(200);
    expect(line).not.toHaveBeenCalled();
    expect((await view(tripId)).money.find((m) => m.userId === A)?.net).toBe(1200);
    expect((await edit([A, B, C])).status).toBe(200);
  });

  it("are open to everyone on the trip, without the payout account of a bill they are not on", async () => {
    const tripId = await makeTrip();
    const billId = await makeBill(A, 300, [A, B], tripId);
    const seen = await call(billRoute.GET, C, { billId }, undefined, "GET");
    expect(seen.status).toBe(200);
    expect(JSON.stringify(seen.body)).not.toContain("1234567890");
  });

  it("cannot be paid, marked, reminded of or joined by a Guest through any route, and nothing is written", async () => {
    const { hotel } = await madeTrip();
    await Bill.updateOne({ _id: hotel }, { $push: { participants: { kind: "guest_placeholder", name: "G", amount: 0, paymentStatus: "unpaid" } } });
    const before = JSON.stringify(await Bill.findById(hotel).lean());
    const rows = (await Bill.findById(hotel).lean())!.participants;
    slip.now = goodSlip(1000);
    const tries = [
      await call(participants.PATCH, A, { billId: hotel }, { userId: B, paymentStatus: "paid" }, "PATCH"),
      await call(billSlip.POST, B, { billId: hotel }, slipForm()),
      await call(billRemind.POST, A, { billId: hotel }),
      await call(invite.POST, A, { billId: hotel }, { participantId: String(rows.at(-1)!._id) }),
      await call(adminBill.PUT, ADMIN, { billId: hotel }, { participants: [{ _id: String(rows.find((r) => String(r.userId) === B)!._id), paymentStatus: "paid" }] }, "PUT"),
    ];
    expect(tries.map((t) => t.status)).toEqual([409, 409, 409, 409, 409]);
    expect(JSON.stringify(await Bill.findById(hotel).lean())).toBe(before);
    expect(await SlipReference.countDocuments()).toBe(0);
  });

  it("are not paid by a slip whose check began before they joined", async () => {
    const tripId = await makeTrip();
    const billId = await makeBill(A, 200, [A, B]);
    slip.now = goodSlip(100);
    slip.during = async () => {
      expect((await store.joinTrip(tripId, billId, A)).ok).toBe(true);
    };
    const answer = await call(billSlip.POST, B, { billId }, slipForm());
    expect(answer.status).toBe(409);
    expect(answer.body.message).toContain("ทริป");
    expect((await Bill.findById(billId).lean())!.participants.find((p) => String(p.userId) === B)!.paymentStatus).toBe("unpaid");
    // The slip pays nothing, so it is free for the trip.
    expect(await SlipReference.countDocuments()).toBe(0);
  });
});

describe("a draft opened onto a trip (#173)", () => {
  const people = (ids: string[], total: number) => ids.map((userId) => ({ kind: "user", userId, name: NAMES[userId], amount: total / ids.length }));
  /** A draft of `owner` with `with_`, as a spin of "กินไหนดี" leaves it. */
  async function makeDraft(owner: string, with_: string[]): Promise<string> {
    const made = await call(drafts.POST, owner, {}, { splitType: "equal", title: "Krua", participants: people(with_, 0) });
    expect(made.status, made.body.error).toBe(201);
    return String((made.body.bill as { _id: string })._id);
  }
  const open = (owner: string, billId: string, ids: string[], extra: object = {}) =>
    call(publish.PATCH, owner, { billId }, { title: "Krua", splitType: "equal", totalPrice: 300, items: [{ items: "Food", price: 300 }], participants: people(ids, 300), ...extra }, "PATCH");
  const stillDraft = async (billId: string) => {
    const bill = (await Bill.findById(billId).lean())!;
    expect(bill).toMatchObject({ stage: "draft", totalPrice: 0 });
    expect(bill.tripId ?? null).toBeNull();
    expect(bill.publishedAt ?? null).toBeNull();
    return bill;
  };

  it("takes the people of the trip, friends or not, and tells them in the app only", async () => {
    const tripId = await makeTrip();
    // Bob made the draft with Ann; Cat is on the trip but is no friend of his.
    const billId = await makeDraft(B, [A]);
    line.mockClear();
    await db().collection("notifications").deleteMany({});
    const opened = await open(B, billId, [B, A, C], { tripId });
    expect(opened.status, opened.body.error).toBe(200);

    const bill = (await Bill.findById(billId).lean())!;
    expect(bill).toMatchObject({ stage: "active", totalPrice: 300 });
    expect(String(bill.tripId)).toBe(tripId);
    expect((await view(tripId)).bills.map((b) => b._id)).toEqual([billId]);
    expect(line).not.toHaveBeenCalled();
    for (const heard of [A, C]) expect((await notices(heard)).map((n) => n.type)).toEqual(["TRIP_UPDATED"]);
    expect(await notices(B)).toHaveLength(0);
  });

  it("refuses a person from outside, a Guest, a trip that is not the Owner's and a summed trip, and the draft stays", async () => {
    const small = await makeTrip([B]);
    const billId = await makeDraft(A, [B]);
    expect((await open(A, billId, [A, B, C], { tripId: small })).body.error).toBe(store.NOT_ON_TRIP_TEXT);

    const stored = await makeDraft(A, [B, C]);
    const tookNobody = await open(A, stored, [A, B, C], { tripId: small });
    expect([tookNobody.status, tookNobody.body.error]).toEqual([400, store.NOT_ON_TRIP_TEXT]);

    const withGuest = await makeDraft(A, [B]);
    const guestId = oid();
    await Bill.updateOne({ _id: withGuest }, { $push: { participants: { kind: "guest", guestId, name: "G", amount: 0, paymentStatus: "unpaid" } } });
    const guest = await open(A, withGuest, [A, B], { tripId: small, participants: [...people([A, B], 300), { kind: "guest", guestId: String(guestId), name: "G", amount: 0 }] });
    expect([guest.status, guest.body.error]).toEqual([400, expect.stringContaining("Guest")]);

    // Cat is not on the small trip: for her it does not exist.
    const cats = await makeDraft(C, [A]);
    expect((await open(C, cats, [C, A], { tripId: small })).status).toBe(404);

    expect(await notices(B, "TRIP_UPDATED")).toHaveLength(0);
    const { tripId } = await summedTrip();
    expect((await open(A, billId, [A, B], { tripId })).status).toBe(409);
    for (const id of [billId, stored, withGuest, cats]) await stillDraft(id);
    expect((await view(small)).bills).toHaveLength(0);
    expect((await view(tripId)).bills).toHaveLength(2);
  });

  it("stays on the trip when the Summary counted it while it opened", async () => {
    const tripId = await makeTrip();
    await makeBill(A, 300, [A, B], tripId);
    const billId = await makeDraft(A, [B]);
    const save = Bill.prototype.save;
    const spy = vi.spyOn(Bill.prototype, "save").mockImplementationOnce(async function (this: InstanceType<typeof Bill>) {
      const saved = await save.call(this);
      // The bill is open and on the trip: this Summary holds it.
      expect((await sumUp(tripId)).status).toBe(200);
      getServerSession.mockResolvedValue({ user: { id: A, name: "Ann", email: "Ann@example.com", role: "user" } });
      return saved;
    } as never);
    const opened = await open(A, billId, [A, B, C], { tripId });
    spy.mockRestore();
    expect(opened.status, opened.body.error).toBe(200);
    const bill = (await Bill.findById(billId).lean())!;
    expect(bill).toMatchObject({ stage: "active", totalPrice: 300 });
    expect(bill.tripLock).toBeInstanceOf(Date);
    expect((await view(tripId)).bills.map((b) => b._id)).toContain(billId);
  });

  it("is a draft again, as it was stored, when the trip is summed while it opens", async () => {
    // Bob and Cat share no bill yet: only the trip puts them together.
    const tripId = await makeTrip();
    await makeBill(A, 300, [A, B], tripId);
    const billId = await makeDraft(B, [A]);
    // The draft has a photo and charge lines of its own; the opening sends others.
    const OLD = "https://res.cloudinary.com/x/image/upload/v1/smartbill/receipts/old.jpg";
    await Bill.updateOne({ _id: billId }, { $set: { receiptImageUrl: OLD, receiptImagePublicId: "smartbill/receipts/old", wholeBaht: true, chargeLines: [{ kind: "service_charge", name: "Service", value: 10, unit: "percent", rule: "in_proportion", amount: 0 }] } });
    const before = (await Bill.findById(billId).lean())!;
    await db().collection("notifications").deleteMany({});

    const save = Bill.prototype.save;
    let openedAt = -1;
    let openedPhoto = "";
    // The photo store's name, so that the opening takes the new photo as its own.
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "x");
    const spy = vi.spyOn(Bill.prototype, "save").mockImplementationOnce(async function (this: InstanceType<typeof Bill>) {
      expect((await sumUp(tripId)).status).toBe(200);
      getServerSession.mockResolvedValue({ user: { id: B, name: "Bob", email: "Bob@example.com", role: "user" } });
      const saved = await save.call(this);
      const opened = (await Bill.findById(billId).lean())!;
      [openedAt, openedPhoto] = [opened.__v as number, String(opened.receiptImageUrl)];
      return saved;
    } as never);
    const late = await open(B, billId, [B, A, C], {
      tripId,
      receiptImageUrl: OLD.replace("old", "new"),
      receiptImagePublicId: "smartbill/receipts/new",
    });
    spy.mockRestore();
    vi.unstubAllEnvs();
    expect(late.status).toBe(409);
    expect(openedPhoto).toBe(OLD.replace("old", "new"));

    const after = await stillDraft(billId);
    expect(after.participants.map((p) => String(p.userId))).toEqual([B, A]);
    expect(after).toMatchObject({ title: before.title, items: before.items, billStatus: before.billStatus, draftExpiresAt: before.draftExpiresAt });
    expect(after).toMatchObject({ receiptImageUrl: OLD, receiptImagePublicId: "smartbill/receipts/old", wholeBaht: true });
    expect(after.chargeLines).toEqual(before.chargeLines);
    expect(after.chargeLines).toHaveLength(1);
    // Anything that read the opened bill meanwhile cannot save over the draft.
    expect(after.__v).toBeGreaterThan(openedAt);
    expect((await view(tripId)).bills).toHaveLength(1);
    expect(await notices(C, "TRIP_UPDATED")).toHaveLength(0);
    // Cat came on with the trip, without the friends check: outside it she is not Bob's to add.
    expect((await open(B, billId, [B, A, C])).status).toBe(400);
    expect((await open(B, billId, [B, A])).status).toBe(200);
  });
});

describe("the Summary", () => {
  it("is the maker's, stores the Transfers as shown, and tells each person their own sum by LINE", async () => {
    const { tripId } = await madeTrip();
    expect((await sumUp(tripId, B)).status).toBe(403);
    line.mockClear();
    expect((await sumUp(tripId)).status).toBe(200);
    const trip = await view(tripId);
    expect(trip.status).toBe("summed");
    expect(trip.transfers.map(({ from, to, amount, status }) => ({ from, to, amount, status }))).toEqual(
      expect.arrayContaining([
        { from: C, to: A, amount: 1300, status: "unpaid" },
        { from: B, to: A, amount: 400, status: "unpaid" },
      ]),
    );
    expect(line).toHaveBeenCalledTimes(3);
    expect((await notices(C, "TRIP_SUMMED"))[0].message).toContain("คุณต้องโอน 1,300.00 บาท ให้ Ann");
    expect((await notices(A, "TRIP_SUMMED"))[0].message).toMatch(/คุณจะได้รับ .*1,300.00 บาท จาก Cat/);
    expect((await sumUp(tripId)).status).toBe(409);
  });

  it("stores nothing when the figures shown are not the bills' any more", async () => {
    const { tripId, hotel } = await madeTrip();
    const { transfers } = await view(tripId);
    await makeBill(C, 90, [A, B, C], tripId);
    const answer = await call(summary.POST, A, { tripId }, { transfers });
    expect(answer).toMatchObject({ status: 409, body: { changed: true } });
    expect((await view(tripId)).status).toBe("open");
    // And the bills are free again.
    expect((await call(billRoute.PATCH, A, { billId: hotel }, billBody(3000, [A, B]), "PATCH")).status).toBe(200);
  });

  it("locks bills and people for everyone, an Admin too", async () => {
    const { tripId, hotel } = await summedTrip();
    const loose = await makeBill(A, 200, [A, B]);
    const before = JSON.stringify([await Bill.find().sort({ _id: 1 }).lean(), await Trip.find().lean()]);
    const tries = [
      await call(billRoute.PATCH, A, { billId: hotel }, billBody(1000, [A, B, C]), "PATCH"),
      await call(billRoute.PATCH, A, { billId: hotel }, { title: "New name" }, "PATCH"),
      await call(billRoute.DELETE, A, { billId: hotel }, undefined, "DELETE"),
      await call(adminBill.PUT, ADMIN, { billId: hotel }, { title: "New name" }, "PUT"),
      await call(adminBill.DELETE, ADMIN, { billId: hotel }, undefined, "DELETE"),
      await call(tripBills.POST, A, { tripId }, { billId: loose }),
      await call(tripBills.DELETE, A, { tripId }, { billId: hotel }, "DELETE"),
      await call(bills.POST, A, {}, billBody(50, [A, B], { tripId })),
      await call(tripRoute.PATCH, A, { tripId }, { add: [D] }, "PATCH"),
      await call(tripRoute.PATCH, C, { tripId }, { remove: C }, "PATCH"),
      await call(tripRoute.DELETE, A, { tripId }, undefined, "DELETE"),
    ];
    expect(tries.map((t) => t.status)).toEqual([409, 409, 409, 409, 409, 409, 409, 409, 400, 409, 409]);
    expect(JSON.stringify([await Bill.find().sort({ _id: 1 }).lean(), await Trip.find().lean()])).toBe(before);
  });

  it("is undone by its maker until a Transfer is confirmed", async () => {
    const { tripId, hotel, fromB } = await summedTrip();
    expect((await call(summary.DELETE, B, { tripId }, undefined, "DELETE")).status).toBe(403);
    expect((await call(summary.DELETE, A, { tripId }, undefined, "DELETE")).status).toBe(200);
    expect(await notices(C, "TRIP_UPDATED")).not.toHaveLength(0);
    expect((await Trip.findById(tripId).lean())!.transfers).toEqual([]);
    expect((await call(billRoute.PATCH, A, { billId: hotel }, { title: "Hotel" }, "PATCH")).status).toBe(200);
    expect((await call(transferRoute.PATCH, A, { tripId, transferId: fromB }, { received: true }, "PATCH")).status).toBe(404);

    expect((await sumUp(tripId)).status).toBe(200);
    const again = (await view(tripId)).transfers.find((t) => t.from === B)!._id;
    expect((await call(transferRoute.PATCH, A, { tripId, transferId: again }, { received: true }, "PATCH")).status).toBe(200);
    expect((await call(summary.DELETE, A, { tripId }, undefined, "DELETE")).status).toBe(409);
    expect((await view(tripId)).canReopen).toBe(false);
  });

  it("closes the trip at once when nobody has to pay", async () => {
    const tripId = await makeTrip([B]);
    const one = await makeBill(A, 200, [A, B], tripId);
    await makeBill(B, 200, [A, B], tripId);
    expect((await sumUp(tripId)).status).toBe(200);
    expect((await view(tripId)).status).toBe("closed");
    expect((await Bill.findById(one).lean())!.billStatus).toBe("paid");
    expect(await notices(B, "TRIP_SUMMED")).toHaveLength(1);
    expect(await notices(B, "TRIP_CLOSED")).toHaveLength(0);
  });

  it("needs a bill", async () => {
    const tripId = await makeTrip();
    expect((await call(summary.POST, A, { tripId }, { transfers: [] })).status).toBe(409);
    expect((await view(tripId)).status).toBe("open");
  });

  // The moments in between, forced.
  it("counts an edit that lands before the lock, and then asks the maker to look again", async () => {
    const { tripId, hotel } = await madeTrip();
    const { transfers } = await view(tripId);
    const real = Bill.updateMany.bind(Bill);
    const spy = vi.spyOn(Bill, "updateMany").mockImplementationOnce((async (...args: Parameters<typeof real>) => {
      // Read before the trip was shut, saved after it: an edit under way.
      await Bill.updateOne({ _id: hotel }, { $set: { "participants.0.amount": 1200, "participants.1.amount": 800 }, $inc: { __v: 1 } });
      return real(...args);
    }) as never);
    const answer = await call(summary.POST, A, { tripId }, { transfers });
    spy.mockRestore();
    expect(answer).toMatchObject({ status: 409, body: { changed: true } });
  });

  it("refuses the save of an edit that read the bill before the lock", async () => {
    const { tripId, hotel } = await madeTrip();
    const readBefore = (await Bill.findById(hotel))!;
    await sumUp(tripId);
    readBefore.totalPrice = 1;
    readBefore.markModified("participants");
    const { saveIfUnchanged } = await import("@/lib/billSave");
    expect(await saveIfUnchanged(readBefore)).toBe(false);
  });

  it("refuses a new title that was read before the lock on a bill whose money is fixed", async () => {
    const { tripId, hotel } = await madeTrip();
    await Bill.updateOne({ _id: hotel }, { $set: { splitType: "personal" } });
    const real = Bill.findById.bind(Bill);
    const spy = vi.spyOn(Bill, "findById").mockImplementationOnce((async (id: string) => {
      const read = await real(id);
      expect((await sumUp(tripId)).status).toBe(200);
      return read;
    }) as never);
    expect((await call(billRoute.PATCH, A, { billId: hotel }, { title: "Late" }, "PATCH")).status).toBe(409);
    spy.mockRestore();
    expect((await Bill.findById(hotel).lean())!.title).toBe("Bill 3000");
  });

  it("takes back a new bill that was let in just before the trip was shut", async () => {
    const { tripId } = await madeTrip();
    const real = Bill.create.bind(Bill);
    const spy = vi.spyOn(Bill, "create").mockImplementationOnce((async (doc: never) => {
      expect((await store.summarize(tripId, A, (await store.viewTrip((await store.tripFor(tripId, A))!, A)).transfers)).ok).toBe(true);
      return real(doc);
    }) as never);
    const late = await call(bills.POST, B, {}, billBody(60, [A, B], { tripId }));
    spy.mockRestore();
    expect(late.status).toBe(409);
    expect((await view(tripId)).bills).toHaveLength(2);
    expect(await Bill.countDocuments()).toBe(2);
  });

  it("puts right a Summary that stopped half way", async () => {
    const { tripId, hotel } = await madeTrip();
    const summingAt = new Date(Date.now() - 5 * 60_000);
    await Trip.updateOne({ _id: tripId }, { $set: { status: "summing", summingAt } });
    await Bill.updateMany({ tripId }, { $set: { tripLock: summingAt } });
    expect((await view(tripId)).status).toBe("open");
    expect((await call(billRoute.PATCH, A, { billId: hotel }, { title: "Hotel" }, "PATCH")).status).toBe(200);
    expect((await sumUp(tripId)).status).toBe(200);
  });
});

describe("paying a Transfer", () => {
  const pay = (tripId: string, transferId: string, as: string) => call(slipRoute.POST, as, { tripId, transferId }, slipForm());

  it("shows the receiver's account to the sender alone", async () => {
    const { tripId, fromC } = await summedTrip();
    const asked = (as: string) => call(transferRoute.GET, as, { tripId, transferId: fromC }, undefined, "GET");
    expect((await asked(C)).body).toMatchObject({ amount: 1300, paid: false, payee: { name: "Ann", bankAccountNumber: "1234567890" } });
    expect([(await asked(A)).status, (await asked(B)).status, (await asked(D)).status]).toEqual([403, 404, 404]);
  });

  it("is confirmed by a slip that fits, and the last one closes the trip and pays every bill, once", async () => {
    const { tripId, hotel, dinner, fromB, fromC } = await summedTrip();
    slip.now = goodSlip(1300);
    expect(await pay(tripId, fromC, C)).toMatchObject({ status: 200, body: { closed: false } });
    expect((await Bill.findById(hotel).lean())!.billStatus).toBe("unpaid");
    // Its picture is for the two of them.
    const slipSeenBy = async (as: string) => Boolean((await view(tripId, as)).transfers.find((t) => t._id === fromC)?.slip);
    expect([await slipSeenBy(A), await slipSeenBy(B), await slipSeenBy(C)]).toEqual([true, false, true]);

    // Two last confirmations at once.
    line.mockClear();
    slip.now = goodSlip(400, "REF2");
    await Promise.all([pay(tripId, fromB, B), call(transferRoute.PATCH, A, { tripId, transferId: fromB }, { received: true }, "PATCH")]);
    expect((await view(tripId)).status).toBe("closed");
    for (const billId of [hotel, dinner]) {
      const bill = (await Bill.findById(billId).lean())!;
      expect(bill.billStatus).toBe("paid");
      expect(bill.participants.every((p) => p.paymentStatus === "paid" && p.paidAt)).toBe(true);
      expect(bill.participants.filter((p) => String(p.userId) !== String(bill.createdBy)).every((p) => p.paidAmount === p.amount)).toBe(true);
    }
    for (const person of [A, B, C]) expect(await notices(person, "TRIP_CLOSED")).toHaveLength(1);
    expect(line).not.toHaveBeenCalled();
    expect((await call(transferRoute.PATCH, A, { tripId, transferId: fromB }, { received: false }, "PATCH")).status).toBe(409);
  });

  it.each([
    ["too little money", { amount: 1299.99 }, "ยอดในสลิปน้อยกว่า"],
    ["no amount", { amount: undefined }, "อ่านยอดเงิน"],
    ["another account", { receiverAccount: "xxx-x-x1111-x" }, "บัญชีผู้รับ"],
    ["a transfer long before the Summary", { transTimestamp: new Date(Date.now() - 3 * 86_400_000).toISOString() }, "ก่อนวันที่สรุปทริป"],
  ])("refuses a slip with %s, and keeps it for the receiver to see", async (_what, wrong, reason) => {
    const { tripId, fromC } = await summedTrip();
    slip.now = goodSlip(1300, "REF1", wrong);
    const answer = await pay(tripId, fromC, C);
    expect(answer.status).toBe(422);
    expect(answer.body.message).toContain(reason);
    const stored = (await view(tripId)).transfers.find((t) => t._id === fromC)!;
    expect(stored).toMatchObject({ status: "unpaid", slip: { verified: false } });
    expect(await SlipReference.countDocuments()).toBe(0);
  });

  it("refuses an account name that is somebody else's", async () => {
    const { tripId, fromC } = await summedTrip();
    await db().collection("users").updateOne({ _id: new mongoose.Types.ObjectId(A) }, { $set: { bankAccountName: "สมหญิง ใจดี" } });
    slip.now = goodSlip(1300, "REF1", { receiverNames: ["นาย ประยุทธ์ ม"] });
    expect((await pay(tripId, fromC, C)).body.message).toContain("ชื่อบัญชี");
  });

  it("counts a slip once in the whole app, bills and trips together", async () => {
    const billId = await makeBill(A, 2600, [A, C]);
    const { tripId, fromB, fromC } = await summedTrip();
    slip.now = goodSlip(1300);
    expect((await call(billSlip.POST, C, { billId }, slipForm())).status).toBe(200);
    expect((await pay(tripId, fromC, C)).status).toBe(409);
    slip.now = goodSlip(5000, "REF2");
    expect((await pay(tripId, fromC, C)).status).toBe(200);
    expect((await pay(tripId, fromB, B)).status).toBe(409);
    const other = await makeBill(A, 100, [A, B]);
    expect((await call(billSlip.POST, B, { billId: other }, slipForm())).status).toBe(409);
  });

  it("is confirmed by the receiver's word alone, and taken back while the trip is open", async () => {
    const { tripId, fromC, fromB } = await summedTrip();
    const say = (as: string, received: boolean, transferId = fromC) => call(transferRoute.PATCH, as, { tripId, transferId }, { received }, "PATCH");
    expect([(await say(C, true)).status, (await say(B, true)).status]).toEqual([403, 404]);
    expect((await say(A, true)).status).toBe(200);
    expect((await notices(C, "TRIP_UPDATED")).at(-1)!.message).toContain("1,300.00");
    expect((await say(A, false)).status).toBe(200);
    expect((await view(tripId)).transfers.map((t) => t.status)).toEqual(["unpaid", "unpaid"]);
    await say(A, true);
    await say(A, true, fromB);
    expect((await view(tripId)).status).toBe("closed");
  });

  it("keeps a short slip used once the receiver has counted it by hand", async () => {
    const { tripId, fromC } = await summedTrip();
    slip.now = goodSlip(1290);
    await pay(tripId, fromC, C);
    await call(transferRoute.PATCH, A, { tripId, transferId: fromC }, { received: true }, "PATCH");
    const billId = await makeBill(A, 200, [A, C]);
    expect((await call(billSlip.POST, C, { billId }, slipForm())).status).toBe(409);
  });

  it("keeps a slip used when it was sent twice and the first upload fails after the second paid", async () => {
    const { tripId, fromC } = await summedTrip();
    slip.now = goodSlip(1300);
    slip.upload = async () => {
      // The other request, which is still uploading when this one fails.
      slip.upload = async () => {
        slip.upload = null;
      };
      expect((await pay(tripId, fromC, C)).status).toBe(200);
      throw new Error("upload failed");
    };
    expect((await pay(tripId, fromC, C)).status).toBe(500);
    expect(await SlipReference.countDocuments({ reference: "REF1" })).toBe(1);
    const billId = await makeBill(A, 200, [A, C]);
    expect((await call(billSlip.POST, C, { billId }, slipForm())).status).toBe(409);
  });

  it("keeps a short slip used when the receiver confirms while it is checked, or after another picture", async () => {
    const { tripId, fromC, fromB } = await summedTrip();
    const received = (transferId: string) => call(transferRoute.PATCH, A, { tripId, transferId }, { received: true }, "PATCH");
    slip.now = goodSlip(1290);
    slip.during = () => received(fromC);
    expect((await pay(tripId, fromC, C)).status).toBe(422);
    slip.during = null;
    slip.now = goodSlip(390, "REF2");
    await pay(tripId, fromB, B);
    slip.now = goodSlip(1, "REF3", { receiverAccount: "xxx-x-x1111-x" });
    await pay(tripId, fromB, B);
    await received(fromB);
    expect((await SlipReference.find().lean()).map((r) => r.reference).sort()).toEqual(["REF1", "REF2"]);
  });

  it("leaves no slip claimed when the upload fails, and frees what the receiver's word stood for when it is taken back", async () => {
    const { tripId, fromC } = await summedTrip();
    slip.now = goodSlip(1300);
    slip.upload = async () => {
      throw new Error("upload failed");
    };
    expect((await pay(tripId, fromC, C)).status).toBe(500);
    expect(await SlipReference.countDocuments()).toBe(0);
    slip.upload = null;
    slip.now = goodSlip(100, "REF2");
    await pay(tripId, fromC, C);
    for (const received of [true, false]) {
      await call(transferRoute.PATCH, A, { tripId, transferId: fromC }, { received }, "PATCH");
      expect(await SlipReference.countDocuments()).toBe(received ? 1 : 0);
    }
  });

  it("frees a second good slip that came too late", async () => {
    const { tripId, fromC } = await summedTrip();
    slip.now = goodSlip(1300, "REF1");
    slip.upload = async () => {
      slip.upload = null;
      slip.now = goodSlip(1300, "REF2");
      expect((await pay(tripId, fromC, C)).status).toBe(200);
    };
    expect((await pay(tripId, fromC, C)).status).toBe(409);
    expect((await SlipReference.find().lean()).map((r) => r.reference)).toEqual(["REF2"]);
    expect(dropped).toEqual([`smartbill/slips/trips/${tripId}/${fromC}_REF1`]);
  });

  it("frees on reopening only slips of the Transfers it undid", async () => {
    const { tripId } = await summedTrip();
    const real = Bill.updateMany.bind(Bill);
    // A reopening that stalls while the trip is summed up again and paid.
    const spy = vi.spyOn(Bill, "updateMany").mockImplementationOnce((async (...args: Parameters<typeof real>) => {
      expect((await sumUp(tripId)).status).toBe(200);
      slip.now = goodSlip(1300);
      expect((await pay(tripId, (await view(tripId)).transfers.find((t) => t.from === C)!._id, C)).status).toBe(200);
      return real(...args);
    }) as never);
    await store.reopen(tripId, A);
    spy.mockRestore();
    expect(await SlipReference.countDocuments({ reference: "REF1" })).toBe(1);
    // Its lock is the later Summary's, and stays.
    expect(await Bill.countDocuments({ tripId, tripLock: null })).toBe(0);
  });

  it("stands though noting its slip fails, and asking again finishes that", async () => {
    const { tripId, fromC } = await summedTrip();
    slip.now = goodSlip(1290);
    await pay(tripId, fromC, C);
    const say = () => call(transferRoute.PATCH, A, { tripId, transferId: fromC }, { received: true }, "PATCH");
    const spy = vi.spyOn(SlipReference, "create").mockRejectedValueOnce(new Error("down") as never);
    expect((await say()).status).toBe(200);
    spy.mockRestore();
    expect(await SlipReference.countDocuments()).toBe(0);
    expect((await say()).status).toBe(409);
    expect(await SlipReference.countDocuments()).toBe(1);
  });

  it("is never followed by a reopening, also when it was taken back", async () => {
    const { tripId, fromC } = await summedTrip();
    for (const received of [true, false]) await call(transferRoute.PATCH, A, { tripId, transferId: fromC }, { received }, "PATCH");
    expect((await view(tripId)).canReopen).toBe(false);
    expect((await call(summary.DELETE, A, { tripId }, undefined, "DELETE")).status).toBe(409);
  });

  it("gives the slip back when the trip is opened again while it is checked", async () => {
    const { tripId, fromC } = await summedTrip();
    slip.now = goodSlip(1300);
    slip.during = async () => {
      expect((await store.reopen(tripId, A)).ok).toBe(true);
    };
    expect((await pay(tripId, fromC, C)).status).toBe(409);
    expect(await SlipReference.countDocuments()).toBe(0);
    expect((await view(tripId)).status).toBe("open");
  });

  it("is asked for by its receiver, once a day", async () => {
    const { tripId, fromC } = await summedTrip();
    line.mockClear();
    const ask = (as: string) => call(remindRoute.POST, as, { tripId, transferId: fromC });
    expect((await ask(C)).status).toBe(403);
    expect((await ask(A)).body.results).toMatchObject([{ userId: C, outcome: "line" }]);
    expect(line.mock.calls[0][1]).toContain(`/trips/${tripId}/pay/${fromC}`);
    expect((await ask(A)).body.results).toMatchObject([{ outcome: "today" }]);
    expect(line).toHaveBeenCalledTimes(1);
    // Summed up again, the Transfer is a new one, the debt and its limits are not.
    await call(summary.DELETE, A, { tripId }, undefined, "DELETE");
    await sumUp(tripId);
    const again = (await view(tripId)).transfers.find((t) => t.from === C)!._id;
    expect((await call(remindRoute.POST, A, { tripId, transferId: again })).body.results).toMatchObject([{ outcome: "today" }]);
  });
});

describe("the rest of the app", () => {
  it("counts a trip's money once: nothing while open, then the Transfers", async () => {
    vi.stubEnv("CRON_SECRET", "s");
    const outstanding = async () => ((await call(overview.GET, ADMIN, {}, undefined, "GET")).body.stats as { outstandingAmount: number }).outstandingAmount;
    const { tripId } = await madeTrip();
    await makeBill(A, 200, [A, C]);
    expect(await outstanding()).toBe(100);
    expect((await sumUp(tripId)).status).toBe(200);
    expect(await outstanding()).toBe(1800);

    await cron.GET(new Request("http://localhost/api/cron", { headers: { authorization: "Bearer s" } }));
    const told = (await notices(C, "DAILY_UNPAID_SUMMARY"))[0];
    expect(told.message).toContain("1 บิล และ 1 ทริป / ยอดรวม 1400.00");
    expect(await notices(A, "DAILY_UNPAID_SUMMARY")).toHaveLength(0);
  });

  it("sends the summary by LINE on Mondays only, and to the app every day", async () => {
    vi.stubEnv("CRON_SECRET", "s");
    await makeBill(A, 200, [A, C]);
    await db().collection("users").updateOne({ _id: new mongoose.Types.ObjectId(C) }, { $set: { line: { userId: "U-cat" } } });
    const run = async (at: string) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(at) });
      line.mockClear();
      const answer = (await (await cron.GET(new Request("http://localhost/api/cron", { headers: { authorization: "Bearer s" } }))).json()) as { processed: number; linePushFailed: number };
      vi.useRealTimers();
      return { ...answer, line: line.mock.calls.length };
    };
    // 09:00 UTC is 16:00 in Bangkok. 27 December 2026 is a Sunday.
    expect(await run("2026-12-27T09:00:00Z")).toMatchObject({ processed: 1, line: 0, linePushFailed: 0 });
    expect(await run("2026-12-28T09:00:00Z")).toMatchObject({ processed: 1, line: 1 });
    expect(await run("2026-12-29T09:00:00Z")).toMatchObject({ processed: 1, line: 0 });
    // Monday has begun in Bangkok, though not yet in UTC.
    expect(await run("2027-01-03T18:00:00Z")).toMatchObject({ processed: 1, line: 1 });
    expect(await notices(C, "DAILY_UNPAID_SUMMARY")).toHaveLength(4);
  });

  it("names the trip on an Admin's page of the bill", async () => {
    const { hotel } = await summedTrip();
    expect(((await call(adminBill.GET, ADMIN, { billId: hotel }, undefined, "GET")).body.bill as { trip: unknown }).trip).toMatchObject({
      name: "เขาใหญ่",
      status: "summed",
      transfers: expect.arrayContaining([expect.objectContaining({ from: "Cat", to: "Ann", amount: 1300, paid: false, slip: null })]),
    });
  });

  it("lets an Admin confirm in place of the receiver, says so to both, and closes the trip with the last one", async () => {
    const { tripId, hotel, fromB, fromC } = await summedTrip();
    const asAdmin = (transferId: string, as = ADMIN) => call(adminTransfer.PATCH, as, { tripId, transferId }, undefined, "PATCH");
    expect([(await asAdmin(fromC, A)).status, (await asAdmin(fromC, C)).status, (await asAdmin(String(oid()))).status]).toEqual([403, 403, 404]);
    expect((await view(tripId)).transfers.map((t) => t.status)).toEqual(["unpaid", "unpaid"]);

    // A refused slip that did reach Ann is used up, as by her own word.
    slip.now = goodSlip(1290);
    await call(slipRoute.POST, C, { tripId, transferId: fromC }, slipForm());
    expect(await asAdmin(fromC)).toMatchObject({ status: 200, body: { closed: false } });
    expect((await asAdmin(fromC)).status).toBe(409);
    expect(await SlipReference.countDocuments({ reference: "REF1" })).toBe(1);
    expect((await view(tripId)).transfers.find((t) => t._id === fromC)).toMatchObject({ status: "paid", byHand: true, byAdmin: true });
    for (const person of [A, C]) expect((await notices(person, "TRIP_UPDATED")).at(-1)!.message).toContain("ผู้ดูแลระบบยืนยัน");
    expect(await db().collection("auditlogs").countDocuments({ action: "ADMIN_TRANSFER_CONFIRMED", actorId: ADMIN, targetId: tripId })).toBe(1);

    // The receiver came back: their word stands over it.
    await call(transferRoute.PATCH, A, { tripId, transferId: fromC }, { received: false }, "PATCH");
    expect((await view(tripId)).transfers.find((t) => t._id === fromC)).toMatchObject({ status: "unpaid", byAdmin: false });
    await asAdmin(fromC);
    expect((await asAdmin(fromB)).body.closed).toBe(true);
    expect((await Bill.findById(hotel).lean())!.billStatus).toBe("paid");
  });

  it("erases nobody whose trip is not settled; afterwards they are a Deleted user on it", async () => {
    const { tripId, fromB, fromC } = await summedTrip();
    expect(await eraseAccount(C)).toMatchObject({ refused: true, reason: "open-trip", trips: ["เขาใหญ่"], changed: false });
    slip.now = goodSlip(1300);
    await call(slipRoute.POST, C, { tripId, transferId: fromC }, slipForm());
    // Bob's is still open, and his money is not Cat's business.
    expect(await eraseAccount(B)).toMatchObject({ refused: true });
    expect(await eraseAccount(C)).toMatchObject({ ok: true });
    const trip = await view(tripId);
    expect(trip.people.find((p) => p.userId === C)).toMatchObject({ name: "ผู้ใช้ที่ถูกลบ", deleted: true });
    expect(trip.transfers.find((t) => t._id === fromC)?.slip).toBeUndefined();
    // The receiver cannot open a debt nobody can pay.
    expect((await call(transferRoute.PATCH, A, { tripId, transferId: fromC }, { received: false }, "PATCH")).status).toBe(409);
    await call(transferRoute.PATCH, A, { tripId, transferId: fromB }, { received: true }, "PATCH");
    expect((await view(tripId)).status).toBe("closed");
    expect(await eraseAccount(A)).toMatchObject({ ok: true });
  });

  it("does not erase a person on an open trip without bills", async () => {
    await makeTrip();
    expect(await eraseAccount(B)).toMatchObject({ refused: true, reason: "open-trip" });
  });
});
