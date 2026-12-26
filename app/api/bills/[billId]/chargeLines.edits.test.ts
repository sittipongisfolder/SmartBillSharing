import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// #93: an opened bill with Charge lines changes its title and note only. Who
// sees the parts, and the Owner's and the Admin's edit. The session and the
// notices are mocked; the routes, mongoose and the database are real.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillCreatedOwner: vi.fn(async () => undefined),
  notifyBillUpdated: vi.fn(async () => undefined),
  notifyBillClosed: vi.fn(async () => undefined),
}));

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import {
  type Body,
  type Stored,
  bills,
  byItem,
  byPercent,
  chargesOf,
  equally,
  formItem,
  plain,
  sentCharges,
} from "@/test/chargeBills";
import * as t from "@/test/payAgain";
import { GET as listBills, POST as createBill } from "@/app/api/bills/route";
import { GET as getBill, PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { GET as adminRead, PUT as adminEdit } from "@/app/api/admin/bills/[billId]/route";

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  vi.clearAllMocks();
  await clearTestMongo();
  await t.seedPeople();
});

async function as(who: mongoose.Types.ObjectId, call: () => Promise<Response>) {
  getServerSession.mockResolvedValueOnce(t.sessionOf(who));
  const res = await call();
  return { status: res.status, body: (await res.json()) as { error?: string; bill: Stored; bills: Stored[] } };
}

const create = (body: object) =>
  as(t.olive, () => createBill(new NextRequest("http://localhost/api/bills", { method: "POST", body: JSON.stringify(body) })));

const read = async (id: unknown, who = t.olive) =>
  (await as(who, () => getBill(new NextRequest(`http://localhost/api/bills/${id}`), { params: Promise.resolve({ billId: String(id) }) }))).body.bill;

describe("an opened bill with lines", () => {
  const params = async () => ({ params: Promise.resolve({ billId: String((await bills())[0]._id) }) });
  const FIXED = "บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด การปรับยอด หรือการปัดเศษ แก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่";
  const ADMIN_FIXED = "บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด การปรับยอด หรือการปัดเศษ แก้รายการ ยอดเงิน หรือวิธีหารไม่ได้ แก้ได้เฉพาะชื่อบิล หมายเหตุ ชื่อผู้ร่วมบิล และสถานะการจ่าย";
  beforeEach(async () => {
    expect((await create(byPercent())).status).toBe(201);
  });

  it("the Owner reads everyone's parts, a Participant only their own, alone and in the list", async () => {
    const [{ _id }] = await bills();
    const seen = (bill: Stored) => bill.participants.map((p) => p.parts?.items);
    const list = async (who: mongoose.Types.ObjectId) => (await as(who, () => listBills())).body.bills[0];
    expect(seen(await read(_id))).toEqual([500, 300, 200]);
    expect(seen(await list(t.olive))).toEqual([500, 300, 200]);
    expect(seen(await read(_id, t.ann))).toEqual([undefined, 300, undefined]);
    expect(seen(await list(t.ann))).toEqual([undefined, 300, undefined]);
  });

  it("an Admin reads the lines and every Share, and nobody's parts, also in the answer to an edit", async () => {
    const [stored] = await bills();
    const ctx = await params();
    const readBill = await as(t.boss, () => adminRead(t.jsonRequest("GET"), ctx));
    const edited = await as(t.boss, () => adminEdit(t.jsonRequest("PUT", { title: "Lunch" }), ctx));
    for (const { status, body } of [readBill, edited]) {
      expect(status).toBe(200);
      expect(body.bill.chargeLines).toEqual(plain(stored.chargeLines));
      expect(body.bill.participants.map((p) => p.amount)).toEqual([549.65, 329.79, 219.86]);
      expect(JSON.stringify(body)).not.toContain('"parts"');
    }
    // Left out of the answer only: the bill keeps them.
    expect(plain((await bills())[0].participants)).toEqual(plain(stored.participants));
  });

  const edit = async (body: object) => {
    const ctx = await params();
    return as(t.olive, () => editBill(t.jsonRequest("PATCH", body), ctx));
  };
  const admin = async (body: object) => {
    const ctx = await params();
    return as(t.boss, () => adminEdit(t.jsonRequest("PUT", body), ctx));
  };

  it.each<[string, object]>([
    ["total", { totalPrice: 300, participants: t.shares({ olive: 100, ann: 100, bob: 100 }) }],
    ["items", { items: [{ items: "Crab", price: 300 }], participants: t.shares({ olive: 100, ann: 100, bob: 100 }) }],
    ["split type", { splitType: "equal" }],
    ["amounts, the sum the same", { title: "Lunch", participants: t.shares({ olive: 550.65, ann: 328.79, bob: 219.86 }) }],
    ["people, one left out", { title: "Lunch", participants: t.shares({ olive: 549.65, ann: 329.79 }) }],
    ["people, one swapped", { title: "Lunch", participants: t.shares({ olive: 549.65, ann: 329.79, cara: 219.86 }) }],
    ["name of a person", { title: "Lunch", participants: t.shares({ olive: 549.65, ann: 329.79, bob: 219.86 }).map((p) => ({ ...p, name: `${p.name}!` })) }],
  ])("the Owner's change of the %s is refused, and the bill stays as it was", async (_name, body) => {
    const before = await bills();
    const res = await edit(body);
    expect([res.status, res.body.error]).toEqual([409, FIXED]);
    expect(await bills()).toEqual(before);
  });

  it("the Owner's change of title and note keeps the money, also when the sheet sends the people as they are", async () => {
    const [before] = await bills();
    const res = await edit({ title: "Lunch", description: "x", participants: t.shares({ olive: 549.65, ann: 329.79, bob: 219.86 }) });
    expect(res.status).toBe(200);
    const [after] = await bills();
    expect(after).toEqual({ ...before, title: "Lunch", description: "x", __v: after.__v });
  });

  it.each<[string, (rows: Array<{ _id: unknown }>) => object]>([
    ["amounts, the sum the same", ([o, a]) => ({ participants: [{ _id: String(o._id), amount: 550.65 }, { _id: String(a._id), amount: 328.79 }] })],
    ["split type", () => ({ splitType: "equal" })],
    ["items", () => ({ items: [{ items: "Crab", price: 1099.3 }] })],
    ["total and amounts", ([o]) => ({ totalPrice: 1100.3, participants: [{ _id: String(o._id), amount: 550.65 }] })],
  ])("the Admin's change of the %s is refused, and the bill stays as it was", async (_name, body) => {
    const before = await bills();
    const res = await admin(body(before[0].participants));
    expect([res.status, res.body.error]).toEqual([409, ADMIN_FIXED]);
    expect(await bills()).toEqual(before);
  });

  it("the Admin still changes the title and a payment status", async () => {
    const [before] = await bills();
    const ann = String(before.participants[1]._id);
    expect((await admin({ title: "Lunch" })).status).toBe(200);
    expect((await admin({ participants: [{ _id: ann, paymentStatus: "paid" }] })).status).toBe(200);
    const [after] = (await bills()) as unknown as Stored[];
    expect(chargesOf(plain(after))).toEqual(sentCharges(byPercent()));
    expect(after.participants[1]).toMatchObject({ paymentStatus: "paid" });
  });
});

// #93: the same two edits on every kind of bill whose money is fixed by its
// lines or its rounding, once people have paid. Ann paid 50 of her Share, Bob
// all of his.
describe.each<{ kind: string; body: Body; guest?: boolean }>([
  { kind: "by-item bill with lines", body: byItem() },
  { kind: "percent bill with lines", body: byPercent() },
  { kind: "equal bill with lines", body: equally() },
  { kind: "equal bill with whole baht only", body: equally({ totalPrice: 100, items: [formItem("Rice", 100)], chargeLines: undefined, wholeBaht: true }) },
  { kind: "equal bill with lines and a Guest", body: equally(), guest: true },
])("an opened $kind, partly paid", ({ body: opened, guest }) => {
  beforeEach(async () => {
    expect((await create(opened)).status).toBe(201);
    const [bill] = await bills();
    const money = { "participants.1.paidAmount": 50, "participants.2.paidAmount": bill.participants[2].amount, "participants.2.paymentStatus": "paid", "participants.2.paidAt": t.LONG_AGO, billStatus: "pending" };
    await t.db().collection("bills").updateOne({ _id: bill._id }, { $set: money });
    // The row a Guest who joined the draft leaves (POST /api/guest/join).
    if (guest) {
      await t.db().collection("bills").updateOne({ _id: bill._id }, { $set: { "participants.2.kind": "guest", "participants.2.guestId": t.guest }, $unset: { "participants.2.userId": "" } });
    }
  });

  const send = async (who: mongoose.Types.ObjectId, method: string, body: object) => {
    const params = { params: Promise.resolve({ billId: String((await bills())[0]._id) }) };
    return as(who, () => (method === "PUT" ? adminEdit : editBill)(t.jsonRequest(method, body), params));
  };

  it("takes the title and note the edit sheet sends, and keeps lines, parts and payments", async () => {
    const [before] = await bills();
    expect((await send(t.olive, "PATCH", { title: "Lunch", description: "x" })).status).toBe(200);
    const [after] = await bills();
    expect(after).toEqual({ ...before, title: "Lunch", description: "x", __v: after.__v });
  });

  it("refuses the money of a sheet that does not know the lines, in the field the sheet shows", async () => {
    const before = await bills();
    const total = before[0].totalPrice + 200;
    const res = await send(t.olive, "PATCH", {
      title: "Lunch", description: "x", splitType: "equal", totalPrice: total, items: [{ items: "Crab", price: total }],
      participants: t.shares({ olive: 0, ann: 0, bob: 0 }),
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("ให้ลบบิลแล้วสร้างใหม่");
    expect(await bills()).toEqual(before);
  });

  it.each<[string, object]>([
    ["an empty list of items", { items: [] }],
    ["items without a price", { items: [{ items: "Crab" }, { items: "Rice", price: 0 }] }],
    ["a total of 0", { totalPrice: 0 }],
    ["a total that is not money", { totalPrice: "abc" }],
  ])("refuses %s sent with a new title, and stays as it was", async (_name, money) => {
    const before = await bills();
    const res = await send(t.olive, "PATCH", { title: "Lunch", ...money });
    expect([res.status, res.body.error]).toEqual([409, expect.stringContaining("ให้ลบบิลแล้วสร้างใหม่")]);
    expect(await bills()).toEqual(before);
  });

  it("refuses an Admin's amounts, and takes an Admin's title and payment status", async () => {
    const [before] = await bills();
    const [olive, , bob] = before.participants;
    const moved = [{ _id: String(olive._id), amount: olive.amount + 1 }, { _id: String(bob._id), amount: Math.round((bob.amount - 1) * 100) / 100 }];
    const refused = await send(t.boss, "PUT", { title: "Lunch", participants: moved });
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining("แก้รายการ ยอดเงิน หรือวิธีหารไม่ได้")]);
    expect((await bills())[0]).toEqual(before);

    expect((await send(t.boss, "PUT", { title: "Lunch" })).status).toBe(200);
    expect((await send(t.boss, "PUT", { participants: [{ _id: String(bob._id), paymentStatus: "unpaid" }] })).status).toBe(200);
    const [after] = await bills();
    expect(chargesOf(plain(after) as unknown as Stored)).toEqual(chargesOf(plain(before) as unknown as Stored));
    expect([after.title, after.participants[1].paidAmount, after.participants[2].paymentStatus]).toEqual(["Lunch", 50, "unpaid"]);
  });
});

// As before Charge lines, on the three kinds of bill without them.
describe.each<[string, Record<string, unknown>]>([
  ["percent", {}],
  ["equal", { splitType: "equal" }],
  ["by-item", { splitType: "personal" }],
])("an opened %s bill without charges", (_kind, over) => {
  beforeEach(() => t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()], over));
  const edit = (body: object) => as(t.olive, () => editBill(t.jsonRequest("PATCH", body), t.params));

  it.each([[[]], [[{ items: "Crab" }]]])("asks for an item when it is sent %j", async (items) => {
    const before = await bills();
    const res = await edit({ title: "Lunch", items });
    expect([res.status, res.body.error]).toEqual([400, "กรุณาเพิ่มรายการอย่างน้อย 1 รายการ"]);
    expect(await bills()).toEqual(before);
  });

  it("keeps its total when it is sent a total of 0", async () => {
    expect((await edit({ title: "Lunch", totalPrice: 0 })).status).toBe(200);
    expect(await t.storedBill()).toMatchObject({ title: "Lunch", totalPrice: 300 });
  });
});
