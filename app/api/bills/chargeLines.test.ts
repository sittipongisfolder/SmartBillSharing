import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// #88, seam 2 of spec #86: what each writer of a bill's money stores when Charge
// lines are sent, what it refuses, and that a body or a stored bill without them
// behaves as before. The session and the notices are mocked; the routes,
// mongoose and the database are real. Amounts are the reference case of the
// spec, or worked by hand beside the row.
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

import captured from "@/lib/createBill/fixtures/byItemPost.captured.json";
import { hashToken } from "@/lib/tokens";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import * as t from "@/test/payAgain";
import { GET as listBills, POST as createBill } from "@/app/api/bills/route";
import { GET as getBill, PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { POST as saveDraft } from "@/app/api/bills/draft/route";
import { PATCH as updateDraft } from "@/app/api/bills/[billId]/draft/route";
import { PATCH as publishBill } from "@/app/api/bills/[billId]/publish/route";
import { PUT as adminEdit } from "@/app/api/admin/bills/[billId]/route";
import { POST as joinBill } from "@/app/api/guest/join/route";

type Line = { kind: string; name: string; value: number | string; unit: string; rule?: string | null; amount: number };
type Parts = { items: number; lines: number[]; rounding?: number };
type Person = { kind: string; userId?: string; name: string; amount: number; parts?: Parts };
type Body = Record<string, unknown> & { chargeLines?: Line[]; participants: Person[]; totalPrice: number };
type Stored = { _id: unknown; totalPrice: number; stage: string; chargeLines?: Line[]; wholeBaht?: boolean; participants: Person[] };

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  vi.clearAllMocks();
  await clearTestMongo();
  await t.seedPeople();
});

const bills = () => t.db().collection("bills").find().toArray();
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

async function as(who: mongoose.Types.ObjectId, call: () => Promise<Response>) {
  getServerSession.mockResolvedValueOnce(t.sessionOf(who));
  const res = await call();
  return { status: res.status, body: (await res.json()) as { error?: string; bill: Stored; bills: Stored[] } };
}

// ----- the bodies -----

const people = (rows: Array<[number, Parts | undefined]>): Person[] =>
  ([["Olive", t.olive], ["Ann", t.ann], ["Bob", t.bob]] as const).map(([name, id], i) => ({
    kind: "user",
    userId: String(id),
    name,
    amount: rows[i][0],
    ...(rows[i][1] ? { parts: rows[i][1] } : {}),
  }));

const formItem = (name: string, price: number, who?: mongoose.Types.ObjectId) => ({
  items: name,
  qty: 1,
  unit_price: price,
  price,
  line_total: price,
  ...(who ? { splitMode: "single", assignedParticipantKeys: [`user:${who}`] } : {}),
});
const dishes = [formItem("Crab", 500, t.olive), formItem("Rice", 300, t.ann), formItem("Soup", 200, t.bob)];

const lines: Line[] = [
  { kind: "food_discount", name: "ส่วนลด", value: 100, unit: "baht", rule: "in_proportion", amount: 100 },
  { kind: "service_charge", name: "ค่าบริการ", value: 10, unit: "percent", rule: "in_proportion", amount: 90 },
  { kind: "vat", name: "VAT", value: 7, unit: "percent", rule: "in_proportion", amount: 69.3 },
  { kind: "fee", name: "ค่าส่ง", value: 40, unit: "baht", rule: "equally", amount: 40 },
];
const withoutRules = lines.map(({ kind, name, value, unit, amount }) => ({ kind, name, value, unit, amount }));

/** The reference case, by item: Olive (Owner) 542.99, Ann 331.12, Bob 225.19. */
const byItem = (over: Partial<Body> = {}): Body => ({
  title: "Dinner",
  description: "",
  splitType: "personal",
  totalPrice: 1099.3,
  items: dishes,
  chargeLines: lines,
  wholeBaht: false,
  participants: people([
    [542.99, { items: 500, lines: [-50, 45, 34.65, 13.34] }],
    [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
    [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
  ]),
  ...over,
});

/** The same bill at 50, 30 and 20 percent. */
const byPercent = (over: Partial<Body> = {}): Body =>
  byItem({
    splitType: "percentage",
    chargeLines: withoutRules,
    participants: people([
      [549.65, { items: 500, lines: [-50, 45, 34.65, 20] }],
      [329.79, { items: 300, lines: [-30, 27, 20.79, 12] }],
      [219.86, { items: 200, lines: [-20, 18, 13.86, 8] }],
    ]),
    ...over,
  });

/**
 * The same bill split equally. By hand, over three: items 333.34, 333.33, 333.33;
 * -100 = 33.34, 33.33, 33.33; 90 = 30 each; 69.30 = 23.10 each; 40 = 13.34, 13.33, 13.33.
 */
const equalPeople = people([
  [366.44, { items: 333.34, lines: [-33.34, 30, 23.1, 13.34] }],
  [366.43, { items: 333.33, lines: [-33.33, 30, 23.1, 13.33] }],
  [366.43, { items: 333.33, lines: [-33.33, 30, 23.1, 13.33] }],
]);
const equally = (over: Partial<Body> = {}): Body =>
  byItem({ splitType: "equal", chargeLines: withoutRules, participants: equalPeople, ...over });

// ----- the writers -----

/** A draft as POST /api/bills/draft stored it before this ticket (route.ts at 656d886, Bill.create). */
const storeOldDraft = (over: Record<string, unknown> = {}, rows = [t.row.olive(), t.row.ann(), t.row.bob()]) =>
  t.storeBill(rows, { stage: "draft", draftExpiresAt: new Date(Date.now() + 3_600_000), receiptImageUrl: "", billStatus: "unpaid", ...over });

const post = (url: string, body: object) => new NextRequest(url, { method: "POST", body: JSON.stringify(body) });

type Writer = { name: string; draft: boolean; setUp: () => Promise<unknown>; send: (body: object) => ReturnType<typeof as> };
const writers: Writer[] = [
  {
    name: "create",
    draft: false,
    setUp: async () => undefined,
    send: (body) => as(t.olive, () => createBill(post("http://localhost/api/bills", body))),
  },
  {
    name: "save a draft",
    draft: true,
    setUp: async () => undefined,
    send: (body) => as(t.olive, () => saveDraft(post("http://localhost/api/bills/draft", body))),
  },
  {
    name: "update a draft",
    draft: true,
    setUp: () => storeOldDraft(),
    send: (body) => as(t.olive, () => updateDraft(t.jsonRequest("PATCH", body), t.params)),
  },
  {
    name: "publish",
    draft: false,
    setUp: () => storeOldDraft(),
    send: (body) => as(t.olive, () => publishBill(t.jsonRequest("PATCH", body), t.params)),
  },
];
const opening = writers.filter((w) => !w.draft);
const drafting = writers.filter((w) => w.draft);

const read = async (id: unknown, who = t.olive) =>
  (await as(who, () => getBill(new NextRequest(`http://localhost/api/bills/${id}`), { params: Promise.resolve({ billId: String(id) }) }))).body.bill;

const chargesOf = (bill: Stored) => ({
  totalPrice: bill.totalPrice,
  chargeLines: bill.chargeLines,
  wholeBaht: bill.wholeBaht,
  people: bill.participants.map(({ name, amount, parts }) => ({ name, amount, parts })),
});
const sentCharges = (body: Body) => ({
  totalPrice: body.totalPrice,
  chargeLines: body.chargeLines,
  wholeBaht: body.wholeBaht,
  people: body.participants.map(({ name, amount, parts }) => ({ name, amount, parts })),
});

const satang = (baht: number) => Math.round(baht * 100);
const sum = (amounts: number[]) => amounts.reduce((s, a) => s + satang(a), 0);

/** The three sums of a bill with parts, to the satang. */
function expectSums(bill: Stored) {
  const lowers = (kind: string) => kind.endsWith("_discount");
  bill.chargeLines!.forEach((line, i) => {
    expect(sum(bill.participants.map((p) => p.parts!.lines[i])), line.name).toBe(satang(line.amount) * (lowers(line.kind) ? -1 : 1));
  });
  for (const p of bill.participants) {
    expect(sum([p.parts!.items, ...p.parts!.lines, p.parts!.rounding ?? 0]), p.name).toBe(satang(p.amount));
  }
  expect(sum(bill.participants.map((p) => p.amount))).toBe(satang(bill.totalPrice));
}

// ----- AC1 -----

describe.each(writers)("$name with Charge lines: what was sent is what is read back", ({ setUp, send }) => {
  const adjusted = byItem({
    // Typed 1,100.00: +0.70 at 5:3:2.
    totalPrice: 1100,
    chargeLines: [...lines, { kind: "adjustment", name: "ปรับยอด", value: 0.7, unit: "baht", rule: "in_proportion", amount: 0.7 }],
    participants: people([
      [543.34, { items: 500, lines: [-50, 45, 34.65, 13.34, 0.35] }],
      [331.33, { items: 300, lines: [-30, 27, 20.79, 13.33, 0.21] }],
      [225.33, { items: 200, lines: [-20, 18, 13.86, 13.33, 0.14] }],
    ]),
  });
  const lowered = byItem({
    // Typed 1,099.00: -0.30, switched to equally.
    totalPrice: 1099,
    chargeLines: [...lines, { kind: "adjustment", name: "ปรับยอด", value: -0.3, unit: "baht", rule: "equally", amount: -0.3 }],
    participants: people([
      [542.89, { items: 500, lines: [-50, 45, 34.65, 13.34, -0.1] }],
      [331.02, { items: 300, lines: [-30, 27, 20.79, 13.33, -0.1] }],
      [225.09, { items: 200, lines: [-20, 18, 13.86, 13.33, -0.1] }],
    ]),
  });
  const rounded = byItem({
    wholeBaht: true,
    participants: people([
      [543.3, { items: 500, lines: [-50, 45, 34.65, 13.34], rounding: 0.31 }],
      [331, { items: 300, lines: [-30, 27, 20.79, 13.33], rounding: -0.12 }],
      [225, { items: 200, lines: [-20, 18, 13.86, 13.33], rounding: -0.19 }],
    ]),
  });

  it.each<[string, Body]>([
    ["by item", byItem()],
    ["percent", byPercent()],
    ["equal", equally()],
    ["a typed total above", adjusted],
    ["a typed total below, its rule switched", lowered],
    ["whole baht", rounded],
  ])("%s", async (_name, body) => {
    await setUp();
    expect((await send(body)).status).toBeLessThan(300);
    const [stored] = (await bills()) as unknown as Stored[];
    expect(chargesOf(await read(stored._id))).toEqual(sentCharges(body));
    expect(chargesOf(plain(stored))).toEqual(sentCharges(body));
    expectSums(stored);
  });

  it("a value typed as text is stored as its number, a rule left out as the kind's own", async () => {
    await setUp();
    const typed = withoutRules.map((line) => (line.kind === "vat" ? { ...line, value: "7." } : line));
    expect((await send(byItem({ chargeLines: typed }))).status).toBeLessThan(300);
    expect((await read((await bills())[0]._id)).chargeLines).toEqual(lines);
  });

  it("a part a hair off a satang is stored to the satang", async () => {
    await setUp();
    const hair = byItem().participants.map((p) => ({ ...p, parts: { items: p.parts!.items + 1e-9, lines: p.parts!.lines.map((n) => n - 1e-10) } }));
    expect((await send(byItem({ participants: hair }))).status).toBeLessThan(300);
    expect(chargesOf(plain((await bills())[0] as unknown as Stored))).toEqual(sentCharges(byItem()));
  });

  it("the stored lines can be sent back, a rule of null included", async () => {
    await setUp();
    expect((await send(byPercent({ chargeLines: withoutRules.map((line) => ({ ...line, rule: null })) }))).status).toBeLessThan(300);
    expect((await read((await bills())[0]._id)).chargeLines).toEqual(withoutRules);
  });
});

// ----- AC2, AC3, AC4 -----

const LINES_OFF = "ยอดรวม หรือยอดของค่าใช้จ่ายและส่วนลด ไม่ตรงกับที่ระบบคำนวณ กรุณาตรวจรายการและยอดรวมแล้วลองอีกครั้ง";
const PARTS_OFF = "รายละเอียดยอดของแต่ละคนไม่ถูกต้อง กรุณาตรวจยอดแล้วลองอีกครั้ง";
const SHARES_OFF = "ยอดของแต่ละคนรวมกันไม่เท่ากับยอดรวมของบิล กรุณาตรวจยอดแล้วลองอีกครั้ง";
const PERCENT = '"VAT": เปอร์เซ็นต์ต้องอยู่ระหว่าง 0 ถึง 100 และมีทศนิยมไม่เกิน 2 ตำแหน่ง';

const change = (list: Line[], index: number, over: Partial<Line>) => list.map((line, i) => (i === index ? { ...line, ...over } : line));

/** A by-item bill of one 100.00 dish of Olive's and lines of hers alone: everything adds up. */
const olivesOnly = (chargeLines: Line[], total: number): Body =>
  byItem({
    items: [formItem("Crab", 100, t.olive)],
    totalPrice: total,
    chargeLines,
    participants: people([
      [total, { items: 100, lines: chargeLines.map((l) => l.amount) }],
      [0, { items: 0, lines: chargeLines.map(() => 0) }],
      [0, { items: 0, lines: chargeLines.map(() => 0) }],
    ]),
  });
const fee = (name: string): Line => ({ kind: "fee", name, value: 1, unit: "baht", rule: "in_proportion", amount: 1 });

// Each body adds up in every way but the one named, so it would be stored without that check.
const refusals: Array<[string, Body, string]> = [
  [
    "a line's amount is not what its value comes to (service charge 91, VAT 68.30, same total)",
    byItem({
      chargeLines: change(change(lines, 1, { amount: 91 }), 2, { amount: 68.3 }),
      participants: people([
        [542.99, { items: 500, lines: [-50, 46, 33.65, 13.34] }],
        [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
        [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
      ]),
    }),
    LINES_OFF,
  ],
  [
    "the Bill total is not what the lines come to, and no adjustment says so",
    byItem({
      totalPrice: 1100.3,
      participants: people([
        [543.99, { items: 501, lines: [-50, 45, 34.65, 13.34] }],
        [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
        [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
      ]),
    }),
    LINES_OFF,
  ],
  [
    "the per-person amounts of a line do not sum to it (a baht of service charge moved to the fee)",
    byItem({
      participants: people([
        [542.99, { items: 500, lines: [-50, 44, 34.65, 14.34] }],
        [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
        [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "a person's parts do not sum to their Share (a baht of Ann's moved to Olive)",
    byItem({
      participants: people([
        [543.99, { items: 500, lines: [-50, 45, 34.65, 13.34] }],
        [330.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
        [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "the Shares do not sum to the Bill total (a satang short, the parts with them)",
    byItem({
      participants: people([
        [542.98, { items: 499.99, lines: [-50, 45, 34.65, 13.34] }],
        [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
        [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
      ]),
    }),
    SHARES_OFF,
  ],
  [
    "a rounding part takes money from the items",
    byItem({
      wholeBaht: true,
      participants: people([
        [542.99, { items: 499, lines: [-50, 45, 34.65, 13.34], rounding: 1 }],
        [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33], rounding: 0 }],
        [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33], rounding: 0 }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "a rounding part with the whole-baht option off",
    byItem({
      participants: people([
        [543.3, { items: 500, lines: [-50, 45, 34.65, 13.34], rounding: 0.31 }],
        [331, { items: 300, lines: [-30, 27, 20.79, 13.33], rounding: -0.12 }],
        [225, { items: 200, lines: [-20, 18, 13.86, 13.33], rounding: -0.19 }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "one person has no parts",
    byItem({
      participants: byItem().participants.map((p, i) => (i === 1 ? { ...p, parts: undefined } : p)),
    }),
    PARTS_OFF,
  ],
  ["the body says a Bill total of 0 for lines that come to 1,099.30", byItem({ totalPrice: 0 }), LINES_OFF],
  [
    "the adjustment does not stand last, so each person's amounts would be read against the wrong line",
    olivesOnly([{ kind: "adjustment", name: "ปรับยอด", value: 1, unit: "baht", rule: "in_proportion", amount: 1 }, fee("ค่าส่ง")], 102),
    LINES_OFF,
  ],
  [
    "a person has more amounts than the bill has lines",
    byItem({ participants: byItem().participants.map((p) => ({ ...p, parts: { ...p.parts!, lines: [...p.parts!.lines, 0] } })) }),
    PARTS_OFF,
  ],
  [
    "a person's items are below zero",
    byItem({
      participants: people([
        [743.99, { items: 701, lines: [-50, 45, 34.65, 13.34] }],
        [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
        [24.19, { items: -1, lines: [-20, 18, 13.86, 13.33] }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    // Doubles lose the 100 beside 1e300, so without a bound every sum below holds.
    "parts too large to add up exactly cancel each other",
    byItem({
      participants: people([
        [47.99, { items: 0, lines: [1e300, -1e300, 34.65, 13.34] }],
        [34.12, { items: 0, lines: [-1e300, 1e300, 20.79, 13.33] }],
        [1017.19, { items: 1000, lines: [-100, 90, 13.86, 13.33] }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "a rounding part and an adjustment too large to add up exactly cancel each other",
    byPercent({
      wholeBaht: true,
      totalPrice: 1000.01,
      chargeLines: [{ kind: "adjustment", name: "ปรับยอด", value: 0.01, unit: "baht", amount: 0.01 }],
      participants: people([
        [0, { items: 0, lines: [1e300], rounding: -1e300 }],
        [0, { items: 0, lines: [-1e300], rounding: 1e300 }],
        [1000.01, { items: 1000, lines: [0.01], rounding: 0 }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "a part goes against its line, cancelled on the next one (Olive's fee 5,013.34, Ann's -4,986.67)",
    byItem({
      participants: people([
        [542.99, { items: 500, lines: [-50, -4955, 34.65, 5013.34] }],
        [331.12, { items: 300, lines: [-30, 5027, 20.79, -4986.67] }],
        [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "a part goes a satang against its line, where the calculation never does (a fee of 40.00 as 20.01, 20.00 and -0.01)",
    byItem({
      participants: people([
        [549.66, { items: 500, lines: [-50, 45, 34.65, 20.01] }],
        [337.79, { items: 300, lines: [-30, 27, 20.79, 20] }],
        [211.85, { items: 200, lines: [-20, 18, 13.86, -0.01] }],
      ]),
    }),
    PARTS_OFF,
  ],
  [
    "a typed total's adjustment goes against itself by more than rounding (0.04 for three people)",
    byPercent({
      totalPrice: 1000.01,
      chargeLines: [{ kind: "adjustment", name: "ปรับยอด", value: 0.01, unit: "baht", amount: 0.01 }],
      participants: people([
        [500.05, { items: 500, lines: [0.05] }],
        [299.96, { items: 300, lines: [-0.04] }],
        [200, { items: 200, lines: [0] }],
      ]),
    }),
    PARTS_OFF,
  ],
  ["a line without a name", olivesOnly([fee("  ")], 101), "บรรทัดที่ 1: กรุณาใส่ชื่อ"],
  [
    "a value in baht over the maximum",
    olivesOnly([{ ...fee("ค่าส่ง"), value: 1_000_000, amount: 1_000_000 }], 1_000_100),
    '"ค่าส่ง": จำนวนเงินต้องอยู่ระหว่าง 0 ถึง 999,999.99 บาท และมีทศนิยมไม่เกิน 2 ตำแหน่ง',
  ],
  ["11 lines", olivesOnly(Array.from({ length: 11 }, (_, i) => fee(`fee ${i}`)), 111), "เพิ่มค่าบริการ ภาษี ค่าธรรมเนียม และส่วนลดได้ไม่เกิน 10 บรรทัด"],
  ["a name of 41 characters", olivesOnly([fee("ก".repeat(41))], 101), "บรรทัดที่ 1: ชื่อยาวได้ไม่เกิน 40 ตัวอักษร"],
  ["a percent of 101", olivesOnly([{ kind: "vat", name: "VAT", value: 101, unit: "percent", rule: "in_proportion", amount: 101 }], 201), PERCENT],
  [
    "whole baht that is not yes or no",
    byItem({ wholeBaht: "true" }),
    "ข้อมูลยอดเงินของบิลไม่ถูกต้อง กรุณาโหลดหน้านี้ใหม่แล้วลองอีกครั้ง",
  ],
];

describe.each(writers)("$name refuses, and writes nothing, when", ({ setUp, send }) => {
  it.each(refusals)("%s", async (_name, body, error) => {
    await setUp();
    const before = await bills();
    const res = await send(body);
    expect({ status: res.status, error: res.body.error }).toEqual({ status: 400, error });
    expect(await bills()).toEqual(before);
  });

  it("an equal bill's line amount is wrong too", async () => {
    await setUp();
    const before = await bills();
    const res = await send(equally({ chargeLines: change(withoutRules, 3, { amount: 41 }) }));
    expect({ status: res.status, error: res.body.error }).toEqual({ status: 400, error: LINES_OFF });
    expect(await bills()).toEqual(before);
  });

  it("the lines are not a list", async () => {
    await setUp();
    const before = await bills();
    const res = await send({ ...byItem(), chargeLines: "none" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/[ก-๙]/);
    expect(await bills()).toEqual(before);
  });
});

describe.each(opening)("$name: a bill that is opened is whole", ({ setUp, send }) => {
  const discount = (amount: number): Line => ({ kind: "food_discount", name: "ส่วนลด", value: amount, unit: "baht", amount });
  it.each<[string, Body, string]>([
    ["no parts at all on a by-item bill", byItem({ participants: byItem().participants.map((p) => ({ ...p, parts: undefined })) }), PARTS_OFF],
    [
      "a discount that empties the bill",
      equally({ totalPrice: 0, chargeLines: [discount(1000)] }),
      "ยอดรวมต้องมากกว่า 0 บาท",
    ],
    [
      "a food discount over the Items total, kept above zero by a fee",
      equally({ totalPrice: 40, chargeLines: [discount(1100), { ...withoutRules[3], value: 140, amount: 140 }] }),
      "ส่วนลดค่าอาหารมากกว่ายอดรวมของรายการ กรุณาแก้ส่วนลดแล้วลองอีกครั้ง",
    ],
    [
      "the same on a by-item bill, whose split the server only checks",
      byItem({
        totalPrice: 40,
        chargeLines: [{ ...discount(1100), rule: "in_proportion" }, { ...lines[3], value: 140, amount: 140 }],
        participants: people([
          [10, { items: 500, lines: [-550, 60] }],
          [10, { items: 300, lines: [-330, 40] }],
          [20, { items: 200, lines: [-220, 40] }],
        ]),
      }),
      "ส่วนลดค่าอาหารมากกว่ายอดรวมของรายการ กรุณาแก้ส่วนลดแล้วลองอีกครั้ง",
    ],
    [
      // 1.60 over three: Ann and Bob are rounded to 1.00 each, the Owner is left with -0.40.
      "whole baht that takes the Owner below zero",
      equally({ totalPrice: 1.6, items: [formItem("Ice", 1.6)], chargeLines: [], wholeBaht: true }),
      "ปัดเป็นบาทเต็มแล้วยอดของเจ้าของบิลติดลบ กรุณาปิดการปัดเศษแล้วลองอีกครั้ง",
    ],
  ])("refuses %s, and writes nothing", async (_name, body, error) => {
    await setUp();
    const before = await bills();
    const res = await send(body);
    expect({ status: res.status, error: res.body.error }).toEqual({ status: 400, error });
    expect(await bills()).toEqual(before);
  });
});

// ----- AC5 -----

describe.each(writers)("$name of an equal bill: the server's own parts", ({ setUp, send }) => {
  it("whatever Shares and parts the body sent", async () => {
    await setUp();
    const participants = people([
      [1, { items: 1, lines: [0, 0, 0, 0] }],
      [999, { items: 999, lines: [9] }],
      [7, undefined],
    ]);
    expect((await send(equally({ participants }))).status).toBeLessThan(300);
    const [stored] = (await bills()) as unknown as Stored[];
    expect(chargesOf(plain(stored))).toEqual(sentCharges(equally()));
  });

  it("whole baht without a Charge line: 100.00 over three is 34, 33, 33", async () => {
    await setUp();
    const res = await send(equally({ totalPrice: 100, items: [formItem("Rice", 100)], chargeLines: undefined, wholeBaht: true }));
    expect(res.status).toBeLessThan(300);
    const bill = await read((await bills())[0]._id);
    expect(bill.wholeBaht).toBe(true);
    expect(bill.participants.map((p) => [p.amount, p.parts])).toEqual([
      [34, { items: 33.34, lines: [], rounding: 0.66 }],
      [33, { items: 33.33, lines: [], rounding: -0.33 }],
      [33, { items: 33.33, lines: [], rounding: -0.33 }],
    ]);
  });
});

// ----- a half-done draft -----

describe.each(drafting)("$name while the bill is half done", ({ setUp, send }) => {
  it("keeps the lines of a percent bill whose percents are not finished, without parts", async () => {
    await setUp();
    const body = byPercent({ participants: people([[549.65, undefined], [0, undefined], [0, undefined]]) });
    expect((await send(body)).status).toBeLessThan(300);
    expect(chargesOf(await read((await bills())[0]._id))).toEqual(sentCharges(body));
  });

  it("keeps percent lines added before any item: a total of 0, nobody has parts", async () => {
    await setUp();
    const chargeLines = [withoutRules[1], withoutRules[2]].map((line) => ({ ...line, amount: 0 }));
    expect((await send(equally({ totalPrice: 0, items: [], chargeLines }))).status).toBeLessThan(300);
    const bill = await read((await bills())[0]._id);
    expect(bill.chargeLines).toEqual(chargeLines);
    expect(bill.totalPrice).toBe(0);
    expect(bill.participants.map((p) => [p.amount, p.parts])).toEqual([[0, undefined], [0, undefined], [0, undefined]]);
  });

  it("keeps the parts of a by-item bill that comes to nothing yet, all of them 0", async () => {
    await setUp();
    const none = { items: 0, lines: [0] };
    const body = byItem({ totalPrice: 0, items: [], chargeLines: [{ ...lines[1], amount: 0 }], participants: people([[0, none], [0, none], [0, none]]) });
    expect((await send(body)).status).toBeLessThan(300);
    expect(chargesOf(await read((await bills())[0]._id))).toEqual(sentCharges(body));
  });

  it("keeps a discount typed before the items: the total is 0, never below", async () => {
    await setUp();
    expect((await send(equally({ totalPrice: 0, items: [], chargeLines: [withoutRules[0]] }))).status).toBeLessThan(300);
    const bill = await read((await bills())[0]._id);
    expect([bill.totalPrice, bill.chargeLines]).toEqual([0, [withoutRules[0]]]);
  });

  it("refuses items over the maximum, also when a discount empties the bill, and writes nothing", async () => {
    await setUp();
    const before = await bills();
    const all: Line = { kind: "food_discount", name: "ส่วนลด", value: 100, unit: "percent", amount: 1_500_000 };
    const res = await send(equally({ totalPrice: 0, items: [formItem("Crab", 1_500_000)], chargeLines: [all] }));
    expect([res.status, res.body.error]).toEqual([400, "ยอดรวมสูงเกินกว่าที่ระบบรองรับ"]);
    expect(await bills()).toEqual(before);
  });

  it("refuses lines that come to more than a bill can hold, and writes nothing", async () => {
    await setUp();
    const before = await bills();
    const big = (kind: string, value: number): Line => ({ kind, name: kind, value, unit: "baht", amount: value });
    const chargeLines = [big("food_discount", 2000), big("fee", 999_999.99), big("fee", 999_999.99)];
    const res = await send(equally({ totalPrice: 1_998_999.98, chargeLines }));
    expect([res.status, res.body.error]).toEqual([400, "ยอดรวมสูงเกินกว่าที่ระบบรองรับ"]);
    expect(await bills()).toEqual(before);
  });
});

describe("a draft with lines", () => {
  const save = writers[1].send;
  const paramsOf = (id: unknown) => ({ params: Promise.resolve({ billId: String(id) }) });
  const draft = async (body: Body) => {
    expect((await save(body)).status).toBe(201);
    return (await bills())[0]._id;
  };

  it("updated without any line keeps no line, no option and no part", async () => {
    const id = await draft(byItem({ wholeBaht: false }));
    // JSON drops an undefined key: this is today's body.
    const today = byItem({ chargeLines: undefined, wholeBaht: undefined, totalPrice: 1000, participants: people([[500, undefined], [300, undefined], [200, undefined]]) });
    expect((await as(t.olive, () => updateDraft(t.jsonRequest("PATCH", today), paramsOf(id)))).status).toBe(200);
    const [stored] = await bills();
    expect("chargeLines" in stored || "wholeBaht" in stored).toBe(false);
    expect(stored.participants.some((p: object) => "parts" in p)).toBe(false);
    expect(stored.participants.map((p: Person) => p.amount)).toEqual([500, 300, 200]);
  });

  it("its lines can still be changed, and it is opened with the lines sent then", async () => {
    const id = await draft(byItem());
    const res = await as(t.olive, () => publishBill(t.jsonRequest("PATCH", byPercent()), paramsOf(id)));
    expect(res.status).toBe(200);
    const [stored] = (await bills()) as unknown as Stored[];
    expect(stored.stage).toBe("active");
    expect(chargesOf(plain(stored))).toEqual(sentCharges(byPercent()));
  });

  it("published: what was counted on the draft is cleared", async () => {
    await storeOldDraft({}, [t.row.olive(), t.row.ann(t.paid({ paidAmount: 100 })), t.row.bob({ paidAmount: 30 })]);
    expect((await writers[3].send(byItem())).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 331.12, paymentStatus: "unpaid", paidAmount: undefined });
    expect(await t.money("bob")).toEqual({ amount: 225.19, paymentStatus: "unpaid", paidAmount: undefined });
  });
});

// ----- AC6 -----

describe("a Guest joins a draft", () => {
  const TOKEN = "invite-token-for-the-test";
  const slotId = new mongoose.Types.ObjectId();
  const slot = (over: Partial<t.Row> = {}): t.Row => ({ _id: slotId, kind: "guest_placeholder", name: "Guest 1", amount: 0, paymentStatus: "unpaid", ...over });

  async function join() {
    await t.db().collection("invites").insertOne({
      billId: t.billId, participantId: slotId, createdBy: t.olive, tokenHash: hashToken(TOKEN),
      revoked: false, maxUses: 1, usedCount: 0, expiresAt: new Date(Date.now() + 3_600_000), createdAt: new Date(),
    });
    const form = new FormData();
    form.set("token", TOKEN);
    form.set("displayName", "Somchai");
    return (await joinBill(new Request("http://localhost/api/guest/join", { method: "POST", body: form }))).status;
  }

  // Shares and parts of two people, written before the slot was on the bill.
  const stale = { items: 500, lines: [-50, 45, 34.65, 20] };
  const equalDraft = (over: Record<string, unknown> = {}) =>
    storeOldDraft(
      { splitType: "equal", totalPrice: 1099.3, items: [{ items: "Crab", price: 1000 }], chargeLines: withoutRules, wholeBaht: false, ...over },
      [t.row.olive({ amount: 549.65, parts: stale }), t.row.ann({ amount: 549.65, parts: stale }), slot()],
    );

  it("equal, with lines: every Share and part is worked out for three, and nothing is counted", async () => {
    await equalDraft();
    expect(await join()).toBe(303);
    const stored = (await t.storedBill()) as unknown as Stored;
    expect(stored.participants.map(({ amount, parts }) => ({ amount, parts }))).toEqual(
      equalPeople.map(({ amount, parts }) => ({ amount, parts })),
    );
    expectSums(stored);
    expect(stored.chargeLines).toEqual(withoutRules);
    expect(stored.participants[2]).toMatchObject({ kind: "guest", name: "Somchai", paymentStatus: "unpaid" });
    expect(stored.participants.some((p) => "paidAmount" in p)).toBe(false);
  });

  it("equal, with a typed total and whole baht: the adjustment and the rounding follow", async () => {
    // 1,100.00: +0.70 over three is 0.24, 0.23, 0.23, so 366.68, 366.66, 366.66 -> 366, 367, 367.
    const adjustment = { kind: "adjustment", name: "ปรับยอด", value: 0.7, unit: "baht", amount: 0.7 };
    await equalDraft({ totalPrice: 1100, chargeLines: [...withoutRules, adjustment], wholeBaht: true });
    expect(await join()).toBe(303);
    const stored = (await t.storedBill()) as unknown as Stored;
    expect(stored.chargeLines).toEqual([...withoutRules, adjustment]);
    expect(stored.participants.map((p) => [p.amount, p.parts!.lines[4], p.parts!.rounding])).toEqual([
      [366, 0.24, -0.68],
      [367, 0.23, 0.34],
      [367, 0.23, 0.34],
    ]);
    expectSums(stored);
  });

  it("equal, its total changed by hand since: the lines are stored with the parts, so they still match", async () => {
    await equalDraft({ totalPrice: 1100 });
    expect(await join()).toBe(303);
    const stored = (await t.storedBill()) as unknown as Stored;
    expect(stored.chargeLines!.map((line) => line.amount)).toEqual([100, 90, 69.3, 40, 0.7]);
    expectSums(stored);
  });

  it("equal, half done (a discount and no item): the Guest still gets in, nobody owes anything", async () => {
    await equalDraft({ totalPrice: 0, items: [], chargeLines: [withoutRules[0]] });
    expect(await join()).toBe(303);
    const stored = (await t.storedBill()) as unknown as Stored;
    expect(stored.participants.map((p) => [p.amount, "parts" in p])).toEqual([[0, false], [0, false], [0, false]]);
  });

  it("percent, with lines: the Shares and parts the Owner saved stay", async () => {
    await equalDraft({ splitType: "percentage" });
    const before = plain((await t.storedBill()) as unknown as Stored);
    expect(await join()).toBe(303);
    expect(chargesOf(plain((await t.storedBill()) as unknown as Stored)).people.map(({ amount, parts }) => ({ amount, parts }))).toEqual(
      chargesOf(before).people.map(({ amount, parts }) => ({ amount, parts })),
    );
  });

  it("equal, a draft stored before Charge lines: the total over three, and no new field", async () => {
    await storeOldDraft({ splitType: "equal", totalPrice: 100 }, [t.row.olive({ amount: 50 }), t.row.ann({ amount: 50 }), slot()]);
    expect(await join()).toBe(303);
    const stored = (await t.storedBill())!;
    expect(stored.participants.map((p: Person) => p.amount)).toEqual([33.34, 33.33, 33.33]);
    expect("chargeLines" in stored || "wholeBaht" in stored).toBe(false);
    expect(stored.participants.some((p: object) => "parts" in p)).toBe(false);
  });
});

// ----- AC7, AC8, AC9: green on the base commit, and must stay so -----

describe.each(writers)("$name with today's body", ({ name, draft, setUp, send }) => {
  const anyId = expect.any(mongoose.Types.ObjectId);
  const anyDate = expect.any(Date);
  const today = {
    title: "Dinner",
    description: "note",
    splitType: "personal",
    totalPrice: 1100,
    items: dishes,
    participants: people([[550, undefined], [330, undefined], [220, undefined]]),
  };

  it("stores the bill field for field as before, and answers with the same", async () => {
    await setUp();
    const res = await send(today);
    const [stored] = await bills();
    const person = (user: mongoose.Types.ObjectId, who: string, amount: number, paid: boolean) => ({
      _id: anyId, kind: "user", userId: user, name: who, amount, paymentStatus: paid ? "paid" : "unpaid",
      ...(paid && name !== "save a draft" ? { paidAt: anyDate } : {}),
    });
    const dish = (items: string, price: number) => ({
      _id: anyId, items, qty: 1, unitPrice: price, price, splitMode: "single", assignedParticipantIds: [anyId],
    });
    expect(stored).toStrictEqual({
      _id: anyId,
      title: "Dinner",
      description: "note",
      items: [dish("Crab", 500), dish("Rice", 300), dish("Soup", 200)],
      totalPrice: 1100,
      splitType: "personal",
      participants: [person(t.olive, "Olive", 550, true), person(t.ann, "Ann", 330, false), person(t.bob, "Bob", 220, false)],
      createdBy: t.olive,
      createdAt: anyDate,
      stage: draft ? "draft" : "active",
      billStatus: "unpaid",
      receiptImageUrl: "",
      __v: expect.any(Number),
      ...(draft ? { draftExpiresAt: anyDate } : { publishedAt: anyDate }),
    });
    expect(plain(res.body.bill)).toEqual(plain(stored));
  });

  it("an empty list and the option off are today's body too, and parts alone are left out", async () => {
    await setUp();
    const parts = { items: 1, lines: [] };
    expect((await send({ ...today, chargeLines: [], wholeBaht: false, participants: today.participants.map((p) => ({ ...p, parts })) })).status).toBeLessThan(300);
    const [stored] = await bills();
    expect("chargeLines" in stored || "wholeBaht" in stored).toBe(false);
    expect(stored.participants.some((p: object) => "parts" in p)).toBe(false);
    expect(stored.participants.map((p: Person) => p.amount)).toEqual([550, 330, 220]);
  });
});

describe("a form that was open before the deploy", () => {
  it("still saves its draft, with the body captured from the old page", async () => {
    const participants = captured.participants.map((p) => (p.kind === "user" ? { ...p, userId: String(t.olive) } : p));
    expect((await writers[1].send({ ...captured, participants })).status).toBe(201);
    const [stored] = await bills();
    expect(stored.totalPrice).toBe(341);
    expect(stored.participants.map((p: Person) => p.amount)).toEqual([273.56, 33.72, 33.72]);
  });

  it("a bill stored before Charge lines is read without any of the new fields", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    const bill = await read(t.billId);
    expect("chargeLines" in bill || "wholeBaht" in bill || bill.participants.some((p) => "parts" in p)).toBe(false);
  });
});

describe("a bill in the first shape ever stored", () => {
  // models/bill.ts at 15e4a81: people without an id or a kind, items of a name and a price, no stage.
  beforeEach(() =>
    t.db().collection("bills").insertOne({
      _id: t.billId, title: "Old", items: [{ items: "Pizza", price: 200 }], totalPrice: 200, splitType: "equal", description: "",
      participants: [
        { userId: t.olive, name: "Olive", amount: 100, paymentStatus: "paid" },
        { userId: t.ann, name: "Ann", amount: 100, paymentStatus: "unpaid" },
      ],
      createdBy: t.olive, createdAt: t.LONG_AGO, billStatus: "unpaid", __v: 0,
    }));

  it("is read, and its money edited by the Owner and by the Admin, without gaining a new field", async () => {
    expect((await read(t.billId)).participants.map((p) => p.amount)).toEqual([100, 100]);
    expect((await as(t.olive, () => editBill(t.jsonRequest("PATCH", { totalPrice: 301 }), t.params))).status).toBe(200);
    expect((await t.storedBill())!.participants.map((p: Person) => p.amount)).toEqual([150.5, 150.5]);
    const [olive, ann] = (await t.storedBill())!.participants;
    const moved = { participants: [{ _id: String(olive._id), amount: 151 }, { _id: String(ann._id), amount: 150 }] };
    expect((await as(t.boss, () => adminEdit(t.jsonRequest("PUT", moved), t.params))).status).toBe(200);
    const stored = (await t.storedBill())!;
    expect(stored.participants.map((p: Person) => p.amount)).toEqual([151, 150]);
    expect("chargeLines" in stored || "wholeBaht" in stored || stored.participants.some((p: object) => "parts" in p)).toBe(false);
  });
});

// ----- who sees the parts, and the two edits of an opened bill (#93) -----

describe("an opened bill with lines", () => {
  const params = async () => ({ params: Promise.resolve({ billId: String((await bills())[0]._id) }) });
  const FIXED = "บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด การปรับยอด หรือการปัดเศษ แก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่";
  const ADMIN_FIXED = "บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด การปรับยอด หรือการปัดเศษ แก้รายการ ยอดเงิน หรือวิธีหารไม่ได้ แก้ได้เฉพาะชื่อบิล หมายเหตุ ชื่อผู้ร่วมบิล และสถานะการจ่าย";
  beforeEach(async () => {
    expect((await writers[0].send(byPercent())).status).toBe(201);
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
