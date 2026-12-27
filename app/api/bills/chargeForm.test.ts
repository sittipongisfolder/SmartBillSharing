import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// #89: what the create form showed is what is stored. The form's own state is
// built as a person types it, its body goes through the real routes into an
// in-memory database, and the bill is read back through the real GET. The
// session and the notices are mocked.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillCreatedOwner: vi.fn(async () => undefined),
}));

import { POST as createBill } from "@/app/api/bills/route";
import { GET as getBill } from "@/app/api/bills/[billId]/route";
import { PATCH as updateDraft } from "@/app/api/bills/[billId]/draft/route";
import { PATCH as publishBill } from "@/app/api/bills/[billId]/publish/route";
import { POST as saveDraft } from "@/app/api/bills/draft/route";
import { buildDraftBody, buildPublishBody, computeBill, type SplitType } from "@/lib/createBill";
import { QUICK_CHARGES, SUGGESTED_CHARGES, chargeName, namedCharge } from "@/lib/createBill/charges";
import { rowsBeforeTotal, shareRows } from "@/lib/chargeView";
import { formProblems, formReducer, initialFormState, type FormAction, type FormState } from "@/lib/createBill/formState";
import { percentView } from "@/lib/createBill/percentRows";
import { stateFromDraft, type SavedDraft } from "@/lib/createBill/reopenDraft";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { type Stored, bills, plain } from "@/test/chargeBills";
import * as t from "@/test/payAgain";

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  vi.clearAllMocks();
  await clearTestMongo();
  await t.seedPeople();
  getServerSession.mockResolvedValue(t.sessionOf(t.olive));
});

type Answer = { error?: string; bill: SavedDraft & Stored };
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as Answer });
const request = (method: string, body?: object) => new NextRequest("http://localhost/api/bills", { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const at = (id: unknown) => ({ params: Promise.resolve({ billId: String(id) }) });
const read = async (id: unknown) => (await answer(await getBill(request("GET"), at(id)))).body.bill;

const run = (start: FormState, ...actions: FormAction[]) => actions.reduce(formReducer, start);
const line = (kind: string, value: string): FormAction[] => [
  { type: "addCharge", id: kind, charge: QUICK_CHARGES.find((c) => c.kind === kind)! },
  { type: "typeCharge", id: kind, text: value },
];
const own = (id: string, name: string, value: string, lowers = false): FormAction[] => [
  { type: "addCharge", id, charge: namedCharge(name, lowers) },
  { type: "typeCharge", id, text: value },
];
const typed = (splitType: SplitType) =>
  run(
    initialFormState(splitType, "o", "i1"),
    { type: "setOwner", userId: String(t.olive), name: "Olive" },
    { type: "setTitle", title: "Dinner" },
    { type: "setDescription", description: "note" },
    { type: "addPerson", person: { localId: "a", kind: "user", userId: String(t.ann), name: "Ann" } },
    { type: "addPerson", person: { localId: "b", kind: "user", userId: String(t.bob), name: "Bob" } },
    { type: "updateItem", id: "i1", patch: { name: "Crab", qty: "2", price: "250" } },
    { type: "addItem", id: "i2" },
    { type: "updateItem", id: "i2", patch: { name: "Rice", price: "300" } },
    { type: "addItem", id: "i3" },
    { type: "updateItem", id: "i3", patch: { name: "Soup", price: "200" } },
    { type: "toggleAssign", itemId: "i1", localId: "o" },
    { type: "toggleAssign", itemId: "i2", localId: "a" },
    { type: "toggleAssign", itemId: "i3", localId: "b" },
    ...(["50", "30", "20"].map((text, i) => ({ type: "typePercent", localId: "oab"[i], text })) as FormAction[]),
  );
const withLines = (splitType: SplitType) => run(typed(splitType), ...line("food_discount", "100"), ...line("service_charge", "10"), ...line("vat", "7"), ...line("fee", "40"));

/** What the screen shows of the money. */
const shown = (s: FormState) => {
  const c = computeBill(s);
  return { wholeBaht: s.wholeBaht, total: c.total.total, lines: c.lines.map((l) => [l.kind, l.name, l.value, l.unit, l.rule ?? undefined, l.amount]), people: c.rows.map((r) => [r.participant.name, r.amount, r.parts?.items, r.parts?.lines, r.parts?.rounding]) };
};
const stored = (b: Stored) => ({
  wholeBaht: b.wholeBaht === true,
  total: b.totalPrice,
  lines: (b.chargeLines ?? []).map((l) => [l.kind, l.name, l.value, l.unit, l.rule ?? undefined, l.amount]),
  people: b.participants.map((p) => [p.name, p.amount, p.parts?.items, p.parts?.lines, p.parts?.rounding]),
});
/** What the Owner typed, without the ids a form makes up for itself. */
const contents = (s: FormState) => {
  const name = (id: string) => s.participants.find((p) => p.localId === id)!.name;
  return {
    ...s,
    ownerKey: name(s.ownerKey!),
    participants: s.participants.map((p) => [p.kind, p.userId, p.name]),
    items: s.items.map((i) => [i.name, i.qty, i.price, s.splitType === "personal" ? i.assignedTo.map(name) : []]),
    lines: s.lines.map((l) => [l.kind, l.name, l.value, l.unit, computeBill(s).lines.find((x) => x.name === l.name)?.rule]),
    percent: s.splitType === "percentage" ? Object.fromEntries(Object.entries(s.percent).map(([id, e]) => [name(id), e])) : {},
  };
};
let n = 0;
const reopen = (b: SavedDraft) => stateFromDraft(b, () => `new${n++}`);

const WHOLE: FormAction = { type: "setWholeBaht", on: true };
const TYPES: SplitType[] = ["equal", "personal", "percentage"];
const FORMS: Array<[string, (type: SplitType) => FormState]> = [
  ["the reference case", withLines],
  ["a typed total above, its rule switched", (type) => run(withLines(type), { type: "typeTotal", value: 1100 }, { type: "setAdjustmentRule", rule: "equally" })],
  ["a typed total below, the fee in proportion", (type) => run(withLines(type), { type: "typeTotal", value: 1099 }, { type: "setChargeRule", id: "fee", rule: "in_proportion" })],
  ["a typed total alone", (type) => run(typed(type), { type: "typeTotal", value: 1100 })],
  // #90: names of the Owner's own, a discount larger than the fees (45.50), and all ten lines beside an adjustment.
  ["named lines, more off the fees than they are", (type) => run(typed(type), ...own("p", "ค่าแพลตฟอร์ม", "5.5"), ...own("s", "ส่วนลดค่าส่ง", "100", true), ...line("fee", "40"), { type: "setChargeRule", id: "p", rule: "in_proportion" })],
  ["ten lines and a typed total", (type) => run(withLines(type), ...own("n0", "🍜".repeat(20), "3"), ...own("n1", chargeName("ที่".repeat(14)), "7.77"), ...own("n2", "off", "12", true), ...SUGGESTED_CHARGES.slice(0, 3).flatMap((c, i) => own(`g${i}`, c.name, "1.01")), { type: "typeTotal", value: 1200 })],
  // What a scanned receipt fills in (27 December): the printed amounts, no clean 10% and 7%.
  ["a receipt's service charge and VAT in baht, rounded", (type) => run(typed(type), { type: "applyRead", title: null, items: typed(type).items, lines: [{ id: "s", kind: "service_charge", name: "ค่าบริการ", value: "99.71", unit: "baht" }, { id: "v", kind: "vat", name: "VAT", value: "74.35", unit: "baht" }], total: 1174 })],
  // #91
  ["whole baht", (type) => run(withLines(type), WHOLE)],
  ["whole baht and a typed total", (type) => run(withLines(type), { type: "typeTotal", value: 1100 }, WHOLE)],
  ["whole baht without a line", (type) => run(typed(type), { type: "updateItem", id: "i2", patch: { price: "300.4" } }, WHOLE)],
  ["a discount in percent alone", (type) => run(typed(type), ...line("food_discount", "12.5"), { type: "setChargeUnit", id: "food_discount", unit: "percent" })],
];

describe.each(TYPES)("%s: what the form showed is stored", (type) => {
  it.each(FORMS)("%s, opened in one step", async (_name, make) => {
    const s = make(type);
    const res = await answer(await createBill(request("POST", buildPublishBody(s))));
    expect(res.body.error).toBeUndefined();
    const [row] = (await bills()) as unknown as Stored[];
    expect(stored(plain(row))).toEqual(shown(s));
    expect(stored(await read(row._id))).toEqual(shown(s));
  });

  it.each(FORMS)("%s, as a draft, reopened, saved again, reopened and opened", async (_name, make) => {
    const s = make(type);
    const first = await answer(await saveDraft(request("POST", buildDraftBody(s))));
    expect(first.body.error).toBeUndefined();
    const id = first.body.bill._id;
    let again = reopen(await read(id));
    expect(contents(again)).toEqual(contents(again.adjustmentRule ? s : { ...s, adjustmentRule: undefined }));
    expect(shown(again)).toEqual(shown(s));
    expect((await answer(await updateDraft(request("PATCH", buildDraftBody(again)), at(id)))).body.error).toBeUndefined();
    expect(stored(await read(id))).toEqual(shown(s));
    again = reopen(await read(id));
    expect((await answer(await publishBill(request("PATCH", buildPublishBody(again)), at(id)))).body.error).toBeUndefined();
    const opened = await read(id);
    expect(opened.stage).toBe("active");
    expect(stored(opened)).toEqual(shown(s));
  });

  it("a bill without lines and without a typed total: no new field is stored, and the draft reopens as typed", async () => {
    for (const s of [typed(type)]) {
      const { body } = await answer(await saveDraft(request("POST", buildDraftBody(s))));
      expect(contents(reopen(await read(body.bill._id)))).toEqual(contents(s));
      expect((await answer(await publishBill(request("PATCH", buildPublishBody(s)), at(body.bill._id)))).status).toBe(200);
      const [row] = await bills();
      expect(row).not.toHaveProperty("chargeLines");
      expect(row).not.toHaveProperty("wholeBaht");
      expect(row.participants.map((p: { amount: number }) => p.amount)).toEqual(computeBill(s).rows.map((r) => r.amount));
    }
  });
});

describe("a draft that is half done", () => {
  const keep = async (s: FormState) => {
    const { body } = await answer(await saveDraft(request("POST", buildDraftBody(s))));
    expect(body.error).toBeUndefined();
    return reopen(await read(body.bill._id));
  };

  it("percents not finished: the lines and the percents typed come back", async () => {
    const s = run(withLines("percentage"), { type: "typePercent", localId: "b", text: "" });
    const again = await keep(s);
    expect(again.lines.map((l) => l.value)).toEqual(["100", "10", "7", "40"]);
    expect(Object.values(again.percent).map((e) => e.percent)).toEqual([50, 30, ""]);
    expect(shown(again)).toEqual(shown(s));
  });

  it.each(TYPES)("%s, a discount larger than the items comes back as typed", async (type) => {
    const s = run(typed(type), ...line("food_discount", "1500"));
    const again = await keep(s);
    expect(shown(again)).toEqual(shown(s));
    expect(again.lines).toMatchObject([{ kind: "food_discount", value: "1500", unit: "baht" }]);
    const correct = (form: FormState) => run(form, { type: "typeCharge", id: form.lines[0].id, text: "100" });
    if (type !== "percentage") return expect(shown(correct(again))).toEqual(shown(correct(s)));
    // Every Share was 0, so the percents are not known: the form asks, and never splits equally by itself.
    expect(formProblems(correct(again)).map((p) => p.field)).toEqual(["percent"]);
    expect(buildDraftBody(correct(again)).participants.map((p) => [p.amount, p.parts])).toEqual([[0, undefined], [0, undefined], [0, undefined]]);
    expect(percentView(correct(again)).rows.map((r) => [r.percentField, r.amountField])).toEqual([["", ""], ["", ""], ["", ""]]);
    // Also after that half-done form was saved once more.
    expect(formProblems(await keep(correct(again))).map((p) => p.field)).toEqual(["percent"]);
    const filled = run(correct(again), ...again.participants.map((p, i): FormAction => ({ type: "typePercent", localId: p.localId, text: ["50", "30", "20"][i] })));
    expect(shown(filled)).toEqual(shown(correct(s)));
  });

  it("lines before any item", async () => {
    const again = await keep(run(initialFormState("equal", "o", "i1"), { type: "setOwner", userId: String(t.olive), name: "Olive" }, ...line("fee", "40")));
    expect(again.items).toMatchObject([{ name: "", qty: "1", price: "" }]);
    expect(again.lines).toMatchObject([{ kind: "fee", name: "ค่าส่ง", value: "40" }]);
    expect(again.typedTotal).toBeNull();
  });

  it("an amount typed in baht for a person is the same Share again", async () => {
    const s = run(withLines("percentage"), { type: "typeAmount", localId: "o", text: "333.33" }, { type: "typeAmount", localId: "a", text: "0.01" }, { type: "typeAmount", localId: "b", text: "765.96" });
    expect(computeBill(await keep(s)).rows.map((r) => r.amount)).toEqual([333.33, 0.01, 765.96]);
  });
});

describe("a draft with whole baht (#91)", () => {
  const save = async (s: FormState) => (await answer(await saveDraft(request("POST", buildDraftBody(s))))).body;
  const again = async (s: FormState) => reopen(await read((await save(s)).bill._id));

  it("percents typed come back as typed, not as those of the rounded Shares, and so do amounts in baht", async () => {
    const s = run(withLines("percentage"), WHOLE);
    expect(Object.values((await again(s)).percent).map((e) => e.percent)).toEqual([50, 30, 20]);
    // Rounding hides which amounts were typed: 333.33, 0.60 and 765.37 are 333.30, 1.00 and 765.00.
    const baht = run(s, ...(["333.33", "0.6", "765.37"].map((text, i) => ({ type: "typeAmount", localId: "oab"[i], text })) as FormAction[]));
    expect(computeBill(baht).rows.map((r) => r.amount)).toEqual([333.3, 1, 765]);
    expect(shown(await again(baht))).toEqual(shown(baht));
  });

  it("percents not finished: the switch and the percents typed come back", async () => {
    const s = run(withLines("percentage"), WHOLE, { type: "typePercent", localId: "b", text: "" });
    const back = await again(s);
    expect([back.wholeBaht, Object.values(back.percent).map((e) => e.percent)]).toEqual([true, [50, 30, ""]]);
  });

  it("switched off and saved again: the option and the rounding parts are gone", async () => {
    const id = (await save(run(typed("personal"), WHOLE))).bill._id;
    const off = run(reopen(await read(id)), { type: "setWholeBaht", on: false });
    expect((await answer(await updateDraft(request("PATCH", buildDraftBody(off)), at(id)))).status).toBe(200);
    const [row] = await bills();
    expect(row).not.toHaveProperty("wholeBaht");
    expect(row).not.toHaveProperty("chargeLines");
    expect(row.participants.some((p: object) => "parts" in p)).toBe(false);
  });

  it("the switch alone, before any item", async () => {
    expect((await again(run(initialFormState("equal", "o", "i1"), { type: "setOwner", userId: String(t.olive), name: "Olive" }, WHOLE))).wholeBaht).toBe(true);
  });

  it.each(TYPES)("%s: rounding that takes the Owner below zero can be saved, says so again, and cannot be opened", async (type) => {
    // 0.53 or 0.54 each; at 1.00 for Ann and for Bob the Owner is at -0.40.
    const prices = ["0.53", "0.54", "0.53"].map((price, i): FormAction => ({ type: "updateItem", id: `i${i + 1}`, patch: { price, qty: "1" } }));
    const percents = ["33.33", "33.33", "33.34"].map((text, i): FormAction => ({ type: "typePercent", localId: "oab"[i], text }));
    const s = run(typed(type), ...prices, ...percents, WHOLE);
    const { error, bill } = await save(s);
    expect(error).toBeUndefined();
    const back = reopen(await read(bill._id));
    for (const form of [s, back]) expect(formProblems(form)).toMatchObject([{ field: "wholeBaht", message: expect.stringContaining("0.40") }]);
    expect(shown(back)).toEqual(shown(s));
    const before = await bills();
    expect((await answer(await publishBill(request("PATCH", buildPublishBody(back)), at(bill._id)))).status).toBe(400);
    expect(await bills()).toEqual(before);
    expect(formProblems(run(back, { type: "setWholeBaht", on: false }))).toEqual([]);
  });
});

describe("a draft of today with Guests", () => {
  it("stored without lines, by item: the names lose the tag the form puts before them, and the seat keeps its id", async () => {
    const s = run(typed("personal"), { type: "addGuest", localId: "g" }, { type: "toggleAssign", itemId: "i3", localId: "g" });
    const { body } = await answer(await saveDraft(request("POST", buildDraftBody(s))));
    const again = reopen(await read(body.bill._id));
    expect(contents(again)).toEqual(contents(s));
    expect(again.participants[3]).toMatchObject({ kind: "guest_placeholder", name: "Guest 1", participantId: expect.any(String) });
  });
});

describe("the receipt photo of a draft", () => {
  const photo = (name: string) => ({ receiptImageUrl: `https://res.cloudinary.com/ours/image/upload/${name}.jpg`, receiptImagePublicId: name });
  beforeEach(() => vi.stubEnv("CLOUDINARY_CLOUD_NAME", "ours"));
  afterEach(() => vi.unstubAllEnvs());
  const photoOf = async () => (({ receiptImageUrl, receiptImagePublicId }) => ({ receiptImageUrl, receiptImagePublicId }))((await bills())[0]);
  const form = () => typed("equal");
  const save = async (over: object) => (await answer(await saveDraft(request("POST", { ...buildDraftBody(form()), ...over })))).body.bill._id;
  const update = async (id: unknown, over: object) => expect((await answer(await updateDraft(request("PATCH", { ...buildDraftBody(form()), ...over }), at(id)))).status).toBe(200);

  it("is stored, answered to the form, replaced by a newer one, and stays when an update or the opening sends none", async () => {
    const id = await save(photo("a"));
    expect(await read(id)).toMatchObject(photo("a"));
    await update(id, {});
    expect(await photoOf()).toEqual(photo("a"));
    await update(id, photo("b"));
    expect(await photoOf()).toEqual(photo("b"));
    await update(id, { receiptImageUrl: photo("c").receiptImageUrl }); // the old id is another photo's
    expect(await photoOf()).toEqual({ ...photo("c"), receiptImagePublicId: undefined });
    expect((await answer(await publishBill(request("PATCH", buildPublishBody(form())), at(id)))).status).toBe(200);
    expect((await photoOf()).receiptImageUrl).toBe(photo("c").receiptImageUrl);
  });

  it("a foreign address is not stored, and does not push out the stored one", async () => {
    const foreign = { receiptImageUrl: "https://evil.example/x.jpg", receiptImagePublicId: "x" };
    const id = await save(foreign);
    expect(await photoOf()).toEqual({ receiptImageUrl: "", receiptImagePublicId: undefined });
    await update(id, photo("a"));
    await update(id, foreign);
    expect(await photoOf()).toEqual(photo("a"));
  });
});

describe("names on a draft", () => {
  const LONG = "ก".repeat(78) + "ขค"; // 80 characters
  const named = (name: string) => run(typed("personal"), { type: "addPerson", person: { localId: "c", kind: "user", userId: String(t.cara), name: "คาราผู้มีชื่อยาวมากๆ".padEnd(60, "ย") } }, { type: "updateItem", id: "i1", patch: { name } }, { type: "assignAll", itemId: "i1" });

  it("an item shared by people with long names keeps its own 80 characters, on the draft and once opened", async () => {
    const s = named(LONG);
    const { body } = await answer(await saveDraft(request("POST", buildDraftBody(s))));
    expect(reopen(await read(body.bill._id)).items[0].name).toBe(LONG);
    expect((await answer(await publishBill(request("PATCH", buildPublishBody(s)), at(body.bill._id)))).status).toBe(200);
    expect((await bills())[0].items[0].items.endsWith(`] ${LONG}`)).toBe(true);
    // Longer than that is still cut, without its tag counted.
    expect((await reopenNamed(LONG + "งง")).items[0].name).toBe(LONG);
  });
  const reopenNamed = async (name: string) => {
    const { body } = await answer(await saveDraft(request("POST", buildDraftBody(named(name)))));
    return reopen(await read(body.bill._id));
  };

  it.each(["[Shared:Olive,Ann,Bobbbbb", "[Shared:Olive,Ann]"])("a row stored before, cut inside or right after its tag (%s): no tag, and its price still counts", async (cut) => {
    const { body } = await answer(await saveDraft(request("POST", buildDraftBody(named("Crab")))));
    await t.db().collection("bills").updateOne({}, { $set: { "items.0.items": cut } });
    const again = reopen(await read(body.bill._id));
    expect(again.items[0].name).toBe("รายการที่ 1");
    expect(computeBill(again).total).toMatchObject({ total: 1000, typed: false });
  });

  it("a draft without a title reopens without one; a typed one stays, also when it starts like the default", async () => {
    const title = async (text: string) => {
      const { body } = await answer(await saveDraft(request("POST", buildDraftBody(run(typed("equal"), { type: "setTitle", title: text })))));
      return [body.bill.title, reopen(await read(body.bill._id)).title];
    };
    const [stored, shownTitle] = await title("");
    expect(stored).toContain("บิลฉบับร่าง");
    expect(shownTitle).toBe("");
    expect((await title("บิลฉบับร่าง ของแม่"))[1]).toBe("บิลฉบับร่าง ของแม่");
  });
});

it("a shared item keeps the order its people were tapped in: the spare satang stays with the same person", async () => {
  // 100.00 over three: the first one tapped, Bob, has 33.34.
  const only: FormAction[] = [{ type: "removeItem", id: "i2" }, { type: "removeItem", id: "i3" }, { type: "updateItem", id: "i1", patch: { price: "100", qty: "1" } }, { type: "clearAssign", itemId: "i1" }];
  const s = run(typed("personal"), ...only, ...["b", "a", "o"].map((localId): FormAction => ({ type: "toggleAssign", itemId: "i1", localId })), ...line("fee", "40"));
  expect(shown(s).people.map((p) => p[2])).toEqual([33.33, 33.33, 33.34]);
  const { body } = await answer(await saveDraft(request("POST", buildDraftBody(s))));
  const again = reopen(await read(body.bill._id));
  expect(contents(again)).toEqual(contents(s));
  expect(shown(again)).toEqual(shown(s));
});

// Whatever a person types within the limits: shown and stored are one.
it("100 random forms, each split type in turn", async () => {
  let seed = 89;
  const next = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
  const money = (max: number) => String(next(max) / 100);
  for (let i = 0; i < 100; i++) {
    const type = TYPES[i % 3];
    let s = typed(type);
    for (const id of ["i1", "i2", "i3"]) s = run(s, { type: "updateItem", id, patch: { price: money(90_000), qty: String(1 + next(3)) } });
    s = run(s, { type: "toggleAssign", itemId: "i1", localId: "a" }, { type: "clearAssign", itemId: next(2) ? "i2" : "i3" });
    if (next(2)) s = run(s, ...line("service_charge", String(next(2000) / 100)));
    if (next(2)) s = run(s, ...line("vat", "7"));
    if (next(2)) s = run(s, ...line("food_discount", String(next(100))), { type: "setChargeUnit", id: "food_discount", unit: next(2) ? "percent" : "baht" });
    s = run(s, ...line("fee", money(9_000)), { type: "setChargeRule", id: "fee", rule: next(2) ? "equally" : "in_proportion" });
    if (next(3) === 0) s = run(s, { type: "typeTotal", value: computeBill(s).total.total + 1 });
    const problems = computeBill(s).rows.some((r) => !r.parts);
    if (problems) continue;
    const res = await answer(await createBill(request("POST", buildPublishBody(s))));
    expect(res.body.error, `form ${i}`).toBeUndefined();
    expect(stored(await read(res.body.bill._id)), `form ${i}`).toEqual(shown(s));
  }
});

// #90: the name the Owner gave, wherever the opened bill's lines are read.
describe("a bill opened with a named line", () => {
  it("has the name on the receipt, in Ann's parts and in her LINE notice, and is told apart from the food", async () => {
    const name = "ค่าจอดรถ <b> 🍜";
    const s = run(typed("personal"), { type: "addPreset", preset: "restaurant", ids: ["r1", "r2"] }, ...own("n", name, "40"), ...own("d", "คูปองวันเกิด", "10", true));
    const { body } = await answer(await createBill(request("POST", buildPublishBody(s))));
    expect(body.error).toBeUndefined();
    const bill = await read(body.bill._id);
    // 1,000 + 100 + 77 + 40 - 10; Ann: 300 + 30 + 23.10 + 13.33 - 3.33
    expect(bill.totalPrice).toBe(1207);
    expect(rowsBeforeTotal(bill as never)).toEqual([{ label: "ค่าบริการ 10%", amount: 100 }, { label: "VAT 7%", amount: 77 }, { label: name, amount: 40 }, { label: "คูปองวันเกิด", amount: -10 }]);
    const ann = bill.participants.find((p) => p.name === "Ann")!;
    expect(shareRows(bill.chargeLines as never, ann).slice(3)).toEqual([{ label: name, amount: 13.33 }, { label: "คูปองวันเกิด", amount: -3.33 }]);

    const texts: string[] = [];
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "test-token");
    vi.stubEnv("PUBLIC_APP_URL", "https://app.example.com");
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      texts.push(JSON.parse(init.body).messages[0].text);
      return { ok: true, text: async () => "" };
    });
    await t.db().collection("users").updateOne({ _id: t.ann }, { $set: { line: { userId: "Ann", linkedAt: t.LONG_AGO }, lineNotifyEnabled: true } });
    const { notifyBillAddedYou } = await vi.importActual<typeof import("@/lib/notify")>("@/lib/notify");
    await notifyBillAddedYou({ billId: bill._id as never, actorUserId: t.olive });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain(`• ${name}: ฿13.33\n• คูปองวันเกิด: `);
  });

  it("the server keeps ten lines and refuses the eleventh the form never sends, and nothing is written", async () => {
    const s = run(typed("equal"), ...Array.from({ length: 10 }, (_, i) => own(`f${i}`, `Fee ${i}`, "3")).flat());
    const more = buildPublishBody(s);
    const line11 = { ...more.chargeLines![0], name: "Fee x" };
    const refused = await answer(await createBill(request("POST", { ...more, totalPrice: 1033, chargeLines: [...more.chargeLines!, line11] })));
    expect(refused.body.error).toContain("10 บรรทัด");
    expect(await bills()).toHaveLength(0);
    expect((await answer(await createBill(request("POST", more)))).body.error).toBeUndefined();
  });
});
