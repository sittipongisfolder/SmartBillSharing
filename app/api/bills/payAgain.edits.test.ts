import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Seams 2 and 4 of spec #13 (ticket #38): the owner's and the admin's edits of
// a share that was already paid, and what the readers say a person owes.
const { getServerSession, push } = vi.hoisted(() => ({ getServerSession: vi.fn(), push: vi.fn(async () => ({ ok: true })) }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/lineNotify", () => ({ pushToUserLine: push, pushToUserLineWithImage: push }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillCreatedOwner: vi.fn(async () => undefined),
  notifyBillUpdated: vi.fn(async () => undefined),
  notifyBillClosed: vi.fn(async () => undefined),
  notifyBillStatusChanged: vi.fn(async () => undefined),
}));

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import * as t from "@/test/payAgain";
import { notifyBillClosed } from "@/lib/notify";
import { GET as getBill, PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { POST as createBill } from "@/app/api/bills/route";
import { PATCH as markPayment } from "@/app/api/bills/[billId]/participants/route";
import { PATCH as publishBill } from "@/app/api/bills/[billId]/publish/route";
import { PUT as adminEdit } from "@/app/api/admin/bills/[billId]/route";
import { GET as adminOverview } from "@/app/api/admin/overview/route";
import { GET as getGuestBill } from "@/app/api/guest/access/[token]/bill/route";
import { GET as dailySummary } from "@/app/api/cron/daily-unpaid-summary/route";

const paidRefusal = (name: string) =>
  `${name} จ่ายแล้ว จึงเปลี่ยนยอดหรือนำออกจากบิลไม่ได้ หากต้องแก้ ให้เปลี่ยนสถานะของ ${name} กลับเป็นยังไม่จ่ายก่อน`;
const GUEST_BILL = "บิลนี้มีผู้ร่วมบิลแบบ Guest จึงแก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่";
const ITEM_BILL = "บิลแบบตามรายการแก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่";

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  vi.clearAllMocks();
  await clearTestMongo();
  await t.seedPeople();
});

async function as<T extends Response>(who: typeof t.olive, call: () => Promise<T>) {
  getServerSession.mockResolvedValueOnce(t.sessionOf(who));
  const res = await call();
  return { status: res.status, body: (await res.json()) as Record<string, never> & { error?: string } };
}
const edit = (body: object) => as(t.olive, () => editBill(t.jsonRequest("PATCH", body), t.params));
const annTo = (amount: number, total = 200 + amount) => edit({ totalPrice: total, participants: t.shares({ olive: 100, ann: amount, bob: 100 }) });
const mark = (body: object) => as(t.olive, () => markPayment(t.jsonRequest("PATCH", body), t.params));
const admin = (body: object) => as(t.boss, () => adminEdit(t.jsonRequest("PUT", body), t.params));
const adminAnn = (over: object, total?: number) =>
  admin({ ...(total ? { totalPrice: total } : {}), participants: [{ _id: String(t.rowIds.ann), ...over }] });

async function expectRefused(call: () => Promise<{ status: number; body: { error?: string } }>, status: number, error: string) {
  const before = await t.storedBill();
  const res = await call();
  expect({ status: res.status, error: res.body.error }).toEqual({ status, error });
  expect(await t.storedBill()).toEqual(before);
}

/** Every shape a paid row of 100 was ever stored in. */
const PAID_SHAPES: Array<[string, Partial<t.Row>]> = [
  ["paid by a slip, with paidAmount", t.paid({ paidAmount: 100, slipInfo: t.slipOf("A") })],
  ["paid by a slip before this change", t.paid({ slipInfo: t.slipOf("A") })],
  ["marked paid by hand before this change (no slip)", t.paid()],
  ["the retired status pending", { paymentStatus: "pending", slipInfo: t.slipOf("A") }],
];

describe.each(PAID_SHAPES)("the owner changes the share of a person who paid 100 (%s)", (_shape, shape) => {
  beforeEach(() => t.storeBill([t.row.olive(), t.row.ann(shape), t.row.bob(t.paid({ paidAmount: 100 }))]));

  it("raised to 150: unpaid with 100 counted, the bill is open again, the rest of the row stays", async () => {
    const before = await t.storedRow("ann");
    expect((await annTo(150)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
    const { paidAt, slipInfo, name, userId } = await t.storedRow("ann");
    expect(paidAt).toBeUndefined();
    expect({ slipInfo, name, userId: String(userId) }).toEqual({ slipInfo: before.slipInfo, name: "Ann", userId: String(t.ann) });
    expect((await t.storedBill())!.billStatus).toBe("pending");
  });

  it("lowered to 70: still paid, 100 counted; raised again to 100: still paid", async () => {
    const paidAt = (await t.storedRow("ann")).paidAt;
    expect((await annTo(70)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 70, paymentStatus: "paid", paidAmount: 100 });
    if (paidAt) expect((await t.storedRow("ann")).paidAt).toEqual(paidAt);
    expect((await t.storedBill())!.billStatus).toBe("paid");
    expect((await annTo(100)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    expect((await annTo(100.01)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 100.01, paymentStatus: "unpaid", paidAmount: 100 });
  });

  it("an admin raising it does the same", async () => {
    expect((await adminAnn({ amount: 150 }, 350)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
    expect((await t.storedRow("ann")).paidAt).toBeUndefined();
    expect((await t.storedBill())!.billStatus).toBe("pending");
  });

  it("cannot be taken off the bill, and nothing is written", () =>
    expectRefused(() => edit({ totalPrice: 200, participants: t.shares({ olive: 100, bob: 100 }) }), 409, paidRefusal("Ann")));
});

describe("the owner's edit", () => {
  it("refuses to take off a person who is short but has money counted, and one whose share fell to 0", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ amount: 150, paidAmount: 100 }), t.row.bob({ amount: 0, paidAmount: 40, ...t.paid() })]);
    await expectRefused(() => edit({ totalPrice: 200, participants: t.shares({ olive: 200, bob: 0 }) }), 409, paidRefusal("Ann"));
    await expectRefused(() => edit({ totalPrice: 250, participants: t.shares({ olive: 100, ann: 150 }) }), 409, paidRefusal("Bob"));
  });

  it("closes the bill again, with a notice, when a lowered share is covered", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ amount: 150, paidAmount: 100 }), t.row.bob(t.paid({ paidAmount: 100 }))]);
    await annTo(100);
    expect((await t.storedBill())!.billStatus).toBe("paid");
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    expect((await t.storedRow("ann")).paidAt).toBeInstanceOf(Date);
    expect(notifyBillClosed).toHaveBeenCalledTimes(1);
  });

  it("an equal split that gains a person moves paid shares: overpaid, and the shares add up", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(t.paid()), t.row.bob()], { splitType: "equal" });
    const res = await edit({ splitType: "equal", totalPrice: 300, participants: t.shares({ olive: 0, ann: 0, bob: 0, cara: 0 }) });
    expect(res.status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 75, paymentStatus: "paid", paidAmount: 100 });
    expect(await t.money("bob")).toEqual({ amount: 75, paymentStatus: "unpaid", paidAmount: 0 });
    const rows = (await t.storedBill())!.participants as t.Row[];
    expect(rows.map((p) => p.amount)).toEqual([75, 75, 75, 75]);
    expect(rows[3]).toMatchObject({ name: "Cara", paymentStatus: "unpaid" });
  });

  it("an equal split of 100.00 between three keeps every satang, and 33.33 paid stays paid at 33.33", async () => {
    await t.storeBill([t.row.olive({ amount: 50 }), t.row.ann(t.paid({ amount: 33.33 })), t.row.bob({ amount: 16.67 })]);
    await edit({ splitType: "equal", totalPrice: 100, participants: t.shares({ olive: 0, ann: 0, bob: 0 }) });
    const rows = (await t.storedBill())!.participants as t.Row[];
    expect(rows.map((p) => p.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(await t.money("ann")).toEqual({ amount: 33.33, paymentStatus: "paid", paidAmount: 33.33 });
    // Ann first in the split takes the odd satang, and owes it.
    await edit({ splitType: "equal", totalPrice: 100, participants: t.shares({ olive: 0, ann: 0, bob: 0 }).sort((a) => (a.name === "Ann" ? -1 : 1)) });
    expect(await t.money("ann")).toEqual({ amount: 33.34, paymentStatus: "unpaid", paidAmount: 33.33 });
  });

  it("a person whose share was 0 has paid nothing: raised to 40 they owe 40", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(t.paid({ amount: 0 })), t.row.bob()]);
    await annTo(40);
    expect(await t.money("ann")).toEqual({ amount: 40, paymentStatus: "unpaid", paidAmount: 0 });
  });

  it("the owner's own row is paid whatever its share", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    await edit({ totalPrice: 400, participants: t.shares({ olive: 200, ann: 100, bob: 100 }) });
    expect(await t.money("olive")).toEqual({ amount: 200, paymentStatus: "paid", paidAmount: undefined });
  });

  it("records what is counted and still due in the audit row", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(t.paid()), t.row.bob()]);
    await annTo(150);
    const log = await t.db().collection("auditlogs").findOne({ action: "BILL_UPDATED" });
    expect(log!.meta).toMatchObject({ total: 350, previousTotal: 300, paidAmount: 100, due: 150 });
  });

  it("is refused as before on a bill with a guest and on one split by item, and nothing is written", async () => {
    const raise = () => edit({ totalPrice: 250, items: [{ items: "Pizza", price: 250 }], participants: t.shares({ olive: 100, ann: 150 }) });
    await t.storeBill([t.row.olive(), t.row.ann(t.paid()), t.row.guest(t.paid())]);
    await expectRefused(raise, 409, GUEST_BILL);
    await t.db().collection("bills").deleteMany({});
    await t.storeBill([t.row.olive(), t.row.ann(t.paid())], { splitType: "personal" });
    await expectRefused(raise, 409, ITEM_BILL);
    // The control: the same body on a bill split by percentage is saved.
    await t.db().collection("bills").deleteMany({});
    await t.storeBill([t.row.olive(), t.row.ann(t.paid())]);
    expect((await raise()).status).toBe(200);
  });
});

describe("marking a payment by hand (Q7)", () => {
  it("paid counts the whole share, also for a person who was short; saying it again changes nothing", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ amount: 150, paidAmount: 100 }), t.row.bob(t.paid({ amount: 70, paidAmount: 100 }))]);
    expect((await mark({ userId: String(t.ann), paymentStatus: "paid" })).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "paid", paidAmount: 150 });
    await mark({ userId: String(t.bob), paymentStatus: "paid" });
    expect(await t.money("bob")).toEqual({ amount: 70, paymentStatus: "paid", paidAmount: 100 });
  });

  it.each(PAID_SHAPES)("unpaid counts nothing (%s)", async (_shape, shape) => {
    await t.storeBill([t.row.olive(), t.row.ann(shape), t.row.bob()]);
    await mark({ userId: String(t.ann), paymentStatus: "unpaid" });
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: 0 });
    expect((await t.storedRow("ann")).paidAt).toBeUndefined();
  });

  it("unpaid resets a person who was short, and the trail says so", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ amount: 150, paidAmount: 100 }), t.row.bob()]);
    await mark({ userId: String(t.ann), paymentStatus: "unpaid" });
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 0 });
    expect(await t.db().collection("auditlogs").countDocuments({ action: "PAYMENT_MARKED_UNPAID" })).toBe(1);
  });

  it("works for a guest, and leaves the owner's own row paid", async () => {
    await t.storeBill([t.row.olive(), t.row.guest()]);
    await mark({ guestId: String(t.guest), paymentStatus: "paid" });
    expect(await t.money("guest")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    await mark({ userId: String(t.olive), paymentStatus: "unpaid" });
    expect(await t.money("olive")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: undefined });
  });
});

describe("the admin's edit (Q10)", () => {
  beforeEach(() => t.storeBill([t.row.olive(), t.row.ann(t.paid()), t.row.guest(t.paid())]));

  it("lowered to 70 stays paid with 100 counted", async () => {
    expect((await adminAnn({ amount: 70 }, 270)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 70, paymentStatus: "paid", paidAmount: 100 });
  });

  it("an unchanged status sent back with the new amount does not undo the reopening", async () => {
    expect((await adminAnn({ amount: 150, paymentStatus: "paid" }, 350)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
    // Nor does "unpaid" for a row stored as unpaid forget the 100, or the coverage of a lowered share.
    await adminAnn({ amount: 150, paymentStatus: "unpaid" });
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
    await adminAnn({ amount: 90, paymentStatus: "unpaid" }, 290);
    expect(await t.money("ann")).toEqual({ amount: 90, paymentStatus: "paid", paidAmount: 100 });
  });

  it.each(["ann", "guest"] as const)("unpaid resets what was counted, paid counts the whole share (%s)", async (who) => {
    const set = (over: object, totalPrice?: number) =>
      admin({ ...(totalPrice ? { totalPrice } : {}), participants: [{ _id: String(t.rowIds[who]), ...over }] });
    await set({ paymentStatus: "unpaid" });
    expect(await t.money(who)).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: 0 });
    await set({ amount: 150, paymentStatus: "paid" }, 350);
    expect(await t.money(who)).toEqual({ amount: 150, paymentStatus: "paid", paidAmount: 150 });
  });

  it("a new name alone leaves an old row's payment as it is stored", async () => {
    await adminAnn({ name: "Anna" });
    expect(await t.storedRow("ann")).toEqual({ ...t.row.ann(t.paid()), name: "Anna" });
  });

  it("shares that do not add up are refused, and nothing is written", () =>
    expectRefused(() => adminAnn({ amount: 150 }), 400, "ยอดของแต่ละคนรวมกันไม่เท่ากับยอดรวมของบิล (300.00 บาท) กรุณาแก้ยอดของผู้ร่วมบิลให้ครบก่อนบันทึก"));
});

describe("a new bill has nothing counted", () => {
  const body = { title: "Dinner", splitType: "percentage", totalPrice: 300, items: [{ items: "Pizza", price: 300 }] };

  it("created: a paid amount sent by the page is not taken", async () => {
    const participants = t.shares({ olive: 200, ann: 100, bob: 0 }).map((p) => ({ ...p, paidAmount: 100 }));
    expect((await as(t.olive, () => createBill(t.jsonRequest("POST", { ...body, participants })))).status).toBe(201);
    const [bill] = await t.db().collection("bills").find().toArray();
    expect(bill.participants.map((p: t.Row) => p.paidAmount)).toEqual([undefined, undefined, undefined]);
  });

  it("published: what was counted on the draft is cleared", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(t.paid({ paidAmount: 100 })), t.row.bob({ paidAmount: 30 })], { stage: "draft" });
    const participants = t.shares({ olive: 100, ann: 100, bob: 100 }).map((p) => ({ ...p, kind: "user", paidAmount: 100 }));
    expect((await as(t.olive, () => publishBill(t.jsonRequest("PATCH", { ...body, participants }), t.params))).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: undefined });
    expect(await t.money("bob")).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: undefined });
  });
});

describe("what a person owes, as the readers say it", () => {
  type Shown = { name: string; paidAmount: number; due: number };
  const shown = (rows: Shown[]) => rows.map(({ name, paidAmount, due }) => ({ name, paidAmount, due }));
  const mixed = () => [
    // An owner row that an old version stored as unpaid: the owner still owes nobody.
    t.row.olive({ paymentStatus: "unpaid", paidAt: undefined }),
    t.row.ann({ amount: 150, paidAmount: 100 }),
    t.row.bob(t.paid({ amount: 70, paidAmount: 100 })),
  ];

  it.each([["the owner", t.olive], ["a participant", t.ann]])("bill GET, for %s", async (_who, viewer) => {
    await t.storeBill(mixed());
    const res = await as(viewer, () => getBill(t.jsonRequest("GET"), t.params));
    expect(shown((res.body.bill as { participants: Shown[] }).participants)).toEqual([
      { name: "Olive", paidAmount: 100, due: 0 },
      { name: "Ann", paidAmount: 100, due: 50 },
      { name: "Bob", paidAmount: 100, due: 0 },
    ]);
  });

  it("bill GET reads rows from before this change", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ paymentStatus: "pending" }), t.row.bob()]);
    const res = await as(t.olive, () => getBill(t.jsonRequest("GET"), t.params));
    expect(shown((res.body.bill as { participants: Shown[] }).participants)).toEqual([
      { name: "Olive", paidAmount: 100, due: 0 },
      { name: "Ann", paidAmount: 100, due: 0 },
      { name: "Bob", paidAmount: 0, due: 100 },
    ]);
  });

  it("guest bill GET, on every row and on the guest's own", async () => {
    await t.storeBill([...mixed(), t.row.guest({ amount: 150, paidAmount: 100 })]);
    const res = await getGuestBill(t.jsonRequest("GET"), { params: Promise.resolve({ token: t.GUEST_TOKEN }) });
    const body = (await res.json()) as { bill: { participants: Shown[] }; guest: Shown; me: Shown };
    expect(shown(body.bill.participants).slice(0, 2)).toEqual([
      { name: "Olive", paidAmount: 100, due: 0 },
      { name: "Ann", paidAmount: 100, due: 50 },
    ]);
    for (const mine of [body.bill.participants[3], body.guest, body.me]) expect(mine).toMatchObject({ paidAmount: 100, due: 50 });
  });

  it("the daily summary totals what is still due", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    await t.storeBill([t.row.olive(), t.row.ann({ amount: 150, paidAmount: 100 }), t.row.bob()]);
    await t.db().collection("bills").insertOne({
      title: "Lunch", totalPrice: 40.1, createdBy: t.olive, createdAt: new Date(), stage: "active", billStatus: "unpaid",
      participants: [{ kind: "user", userId: t.ann, name: "Ann", amount: 40.1, paymentStatus: "unpaid" }],
    });
    await t.db().collection("notificationsettings").insertOne({ userId: t.ann, dailySummaryEnabled: true });
    const res = await dailySummary(new Request("http://localhost/x", { headers: { authorization: "Bearer test-cron-secret" } }));
    expect(res.status).toBe(200);
    const notice = await t.db().collection("notifications").findOne({ userId: t.ann });
    expect(notice!.meta).toMatchObject({ unpaidCount: 2, totalOwed: 90.1 });
    expect(notice!.message).toContain("90.10");
    expect((push.mock.calls as unknown as string[][])[0][1]).toContain("90.10");
  });

  it("the admin overview counts what is still due as outstanding", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ amount: 150, paidAmount: 100 }), t.row.bob()]);
    const res = await as(t.boss, () => adminOverview());
    expect(res.body.stats).toMatchObject({ outstandingAmount: 150, outstandingShares: 2 });
  });
});

describe("a Guest row on a bill whose creator is missing is not the owner's", () => {
  beforeEach(() => t.storeBill([t.row.ann(), t.row.guest()], { createdBy: undefined }));

  it("bill GET says it still owes its share", async () => {
    const res = await as(t.ann, () => getBill(t.jsonRequest("GET"), t.params));
    const { bill } = res.body as unknown as { bill: { participants: object[] } };
    expect(bill.participants[1]).toMatchObject({ paidAmount: 0, due: 100 });
  });

  it("an admin raising its share leaves it unpaid", async () => {
    const res = await as(t.boss, () => adminEdit(t.jsonRequest("PUT", { totalPrice: 250, participants: [{ _id: String(t.rowIds.guest), amount: 150 }] }), t.params));
    expect(res.status).toBe(200);
    expect(await t.money("guest")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 0 });
  });

  it("the admin overview counts it as owed", async () => {
    const res = await as(t.boss, () => adminOverview());
    expect(res.body.stats).toMatchObject({ outstandingAmount: 200, outstandingShares: 2 });
  });
});
