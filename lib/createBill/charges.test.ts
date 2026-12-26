import { describe, expect, it } from "vitest";
import { MAX_ITEMS } from "@/lib/billParticipants";
import { MAX_CHARGE_LINES, MAX_CHARGE_NAME, type ChargeInputKind } from "@/lib/charges";
import { PRESETS, QUICK_CHARGES, SUGGESTED_CHARGES, chargeName, chargeText, isCutToFees, isFull, isNameCut, namedCharge, nameProblem, roomNote, withPreset } from "./charges";
import { formProblems, formReducer, initialFormState, isDirty, statusPill, type FormAction, type FormState } from "./formState";
import { MAX_BILL_ITEMS, buildDraftBody, buildPublishBody, computeBill, roundedToZero, type SplitType } from "./index";

// Ticket #89, seam 3 of spec #86: the form's state and the body it sends.
// Amounts are the spec's reference case, or worked by hand beside the row.
const run = (start: FormState, ...actions: FormAction[]) => actions.reduce(formReducer, start);
const wire = (body: unknown) => JSON.parse(JSON.stringify(body));

const add = (kind: ChargeInputKind): FormAction => ({ type: "addCharge", id: kind, charge: QUICK_CHARGES.find((c) => c.kind === kind)! });
/** One action per key pressed, each with the whole text of the field, as a browser sends it. */
const keys = (id: string, text: string): FormAction[] =>
  Array.from(text, (_, i) => ({ type: "typeCharge", id, text: text.slice(0, i + 1) }));

/** A (Owner) 500.00, B 300.00, C 200.00: the items of the reference case. */
const dinner = (splitType: SplitType) =>
  run(
    initialFormState(splitType, "a", "i1"),
    { type: "setOwner", userId: "u-a", name: "A" },
    { type: "setTitle", title: "Dinner" },
    { type: "addPerson", person: { localId: "b", kind: "user", userId: "u-b", name: "B" } },
    { type: "addPerson", person: { localId: "c", kind: "user", userId: "u-c", name: "C" } },
    { type: "updateItem", id: "i1", patch: { name: "Crab", price: "500" } },
    { type: "addItem", id: "i2" },
    { type: "updateItem", id: "i2", patch: { name: "Rice", price: "300" } },
    { type: "addItem", id: "i3" },
    { type: "updateItem", id: "i3", patch: { name: "Soup", price: "200" } },
    { type: "toggleAssign", itemId: "i1", localId: "a" },
    { type: "toggleAssign", itemId: "i2", localId: "b" },
    { type: "toggleAssign", itemId: "i3", localId: "c" },
    ...(["50", "30", "20"].map((text, i) => ({ type: "typePercent", localId: "abc"[i], text })) as FormAction[]),
  );
const LINES: FormAction[] = [
  add("food_discount"), ...keys("food_discount", "100"),
  add("service_charge"), ...keys("service_charge", "10"),
  add("vat"), ...keys("vat", "7"),
  add("fee"), ...keys("fee", "40"),
];
const reference = (splitType: SplitType, ...more: FormAction[]) => run(dinner(splitType), ...LINES, ...more);
const shares = (s: FormState) => computeBill(s).rows.map((r) => r.amount);
const satang = (n: number) => Math.round(n * 100);

const REFERENCE: Record<SplitType, Array<[number, number, number[]]>> = {
  personal: [[542.99, 500, [-50, 45, 34.65, 13.34]], [331.12, 300, [-30, 27, 20.79, 13.33]], [225.19, 200, [-20, 18, 13.86, 13.33]]],
  percentage: [[549.65, 500, [-50, 45, 34.65, 20]], [329.79, 300, [-30, 27, 20.79, 12]], [219.86, 200, [-20, 18, 13.86, 8]]],
  equal: [[366.44, 333.34, [-33.34, 30, 23.1, 13.34]], [366.43, 333.33, [-33.33, 30, 23.1, 13.33]], [366.43, 333.33, [-33.33, 30, 23.1, 13.33]]],
};
const TYPES = Object.keys(REFERENCE) as SplitType[];

describe("Charge lines on the form", () => {
  it("has no line until the Owner adds one", () => {
    expect(initialFormState("equal", "a", "i1").lines).toEqual([]);
    expect(computeBill(dinner("personal")).lines).toEqual([]);
  });

  it.each(TYPES)("%s: the reference case shows 1,099.30, what each line comes to, the Shares and their parts", (type) => {
    const shown = computeBill(reference(type));
    expect(shown.total.total).toBe(1099.3);
    expect(shown.lineAmounts).toEqual({ food_discount: -100, service_charge: 90, vat: 69.3, fee: 40 });
    expect(shown.rows.map((r) => [r.amount, r.parts?.items, r.parts?.lines])).toEqual(REFERENCE[type]);
    expect(formProblems(reference(type))).toEqual([]);
  });

  it("changes and removes a line: service charge 5% on 900 is 45, VAT 7% of 945 is 66.15", () => {
    const five = reference("personal", ...keys("service_charge", "5"));
    expect(computeBill(five).lineAmounts).toEqual({ food_discount: -100, service_charge: 45, vat: 66.15, fee: 40 });
    const less = run(five, { type: "removeCharge", id: "food_discount" }, { type: "removeCharge", id: "vat" });
    expect(computeBill(less).lineAmounts).toEqual({ service_charge: 50, fee: 40 });
    expect(computeBill(less).total.total).toBe(1090);
  });

  it("adds each of the four lines once", () => {
    expect(reference("personal", ...QUICK_CHARGES.map((charge, i): FormAction => ({ type: "addCharge", id: `again${i}`, charge }))).lines).toHaveLength(4);
  });

  it("a discount is a percent or baht: 10% of 1,000 is 100, 10 baht is 10", () => {
    const s = run(dinner("equal"), add("food_discount"), ...keys("food_discount", "10"));
    expect(computeBill(s).lineAmounts).toEqual({ food_discount: -10 });
    const percent = run(s, { type: "setChargeUnit", id: "food_discount", unit: "percent" });
    expect(computeBill(percent).lineAmounts).toEqual({ food_discount: -100 });
  });

  it("an amount that is no percent does not become one", () => {
    const s = run(dinner("equal"), add("food_discount"), ...keys("food_discount", "250"), { type: "setChargeUnit", id: "food_discount", unit: "percent" });
    expect(s.lines[0]).toMatchObject({ unit: "percent", value: "" });
    expect(computeBill(s).total.total).toBe(1000);
  });
});

describe("typing a value as a person does", () => {
  it("keeps the text at every key and the amount of the number typed so far", () => {
    let s = run(dinner("equal"), add("service_charge"));
    const seen = keys("service_charge", "10.5").map((action) => {
      s = formReducer(s, action);
      return [s.lines[0].value, computeBill(s).lineAmounts.service_charge, computeBill(s).total.total];
    });
    expect(seen).toEqual([["1", 10, 1010], ["10", 100, 1100], ["10.", 100, 1100], ["10.5", 105, 1105]]);
  });

  it("an emptied field is a line that is not there yet: its card stays, it adds and sends nothing", () => {
    const s = reference("personal", { type: "typeCharge", id: "vat", text: "" });
    expect(s.lines.map((l) => l.value)).toEqual(["100", "10", "", "40"]);
    expect(computeBill(s).lineAmounts).toEqual({ food_discount: -100, service_charge: 90, fee: 40 });
    expect(buildPublishBody(s).chargeLines?.map((l) => l.kind)).toEqual(["food_discount", "service_charge", "fee"]);
  });

  it("reads commas and Thai digits as the other money fields do, and stops at 100% and two decimals", () => {
    expect(chargeText("baht", "1,234.567", "")).toBe("1234.56");
    expect(chargeText("baht", "๑๒", "")).toBe("");
    expect(chargeText("percent", "10.555", "10.55")).toBe("10.55");
    expect(chargeText("percent", "100", "10")).toBe("100");
    expect(chargeText("percent", "101", "10")).toBe("10");
    expect(chargeText("percent", ".5", "")).toBe("0.5");
  });
});

describe("the Bill total typed over the computed one", () => {
  it.each(TYPES)("%s: the difference is the adjustment, and there is a way back", (type) => {
    const s = reference(type, { type: "typeTotal", value: 1100 });
    const shown = computeBill(s);
    expect(shown.total).toMatchObject({ total: 1100, typed: true, difference: 0.7 });
    expect(shown.lines.at(-1)).toMatchObject({ kind: "adjustment", name: "ปรับยอด", amount: 0.7 });
    expect(shares(s).reduce((n, a) => n + satang(a), 0)).toBe(110000);
    expect(computeBill(run(s, { type: "useItemsTotal" })).total).toMatchObject({ total: 1099.3, typed: false, difference: 0 });
  });

  it("typing the computed total is no adjustment, and the total then follows the lines", () => {
    const s = reference("equal", { type: "typeTotal", value: 1099.3 });
    expect(s.typedTotal).toBeNull();
    expect(computeBill(run(s, { type: "removeCharge", id: "fee" })).total.total).toBe(1059.3);
  });

  it("a typed total stays when a line is added, and the adjustment shrinks", () => {
    const s = run(dinner("equal"), { type: "typeTotal", value: 1100 }, add("fee"), ...keys("fee", "40"));
    expect(computeBill(s).total).toMatchObject({ total: 1100, difference: 60 });
  });

  it("without a line: the parts say what the typed total did", () => {
    const shown = computeBill(run(dinner("personal"), { type: "typeTotal", value: 1100 }));
    expect(shown.lines).toMatchObject([{ kind: "adjustment", amount: 100 }]);
    expect(shown.rows.map((r) => [r.amount, r.parts])).toEqual([
      [550, { items: 500, lines: [50] }],
      [330, { items: 300, lines: [30] }],
      [220, { items: 200, lines: [20] }],
    ]);
  });
});

describe("the Split rule of a line", () => {
  it("by item starts at the spec's defaults and can be switched", () => {
    const rules = (s: FormState) => computeBill(s).lines.map((l) => l.rule);
    expect(rules(reference("personal", { type: "typeTotal", value: 1100 }))).toEqual(["in_proportion", "in_proportion", "in_proportion", "equally", "in_proportion"]);
    // The fee of 40.00 in proportion is 20, 12, 8.
    const s = reference("personal", { type: "setChargeRule", id: "fee", rule: "in_proportion" });
    expect(computeBill(s).rows.map((r) => r.parts?.lines[3])).toEqual([20, 12, 8]);
    // -0.30 equally is -0.10 each.
    const adjusted = reference("personal", { type: "typeTotal", value: 1099 }, { type: "setAdjustmentRule", rule: "equally" });
    expect(computeBill(adjusted).rows.map((r) => r.parts?.lines[4])).toEqual([-0.1, -0.1, -0.1]);
  });

  it.each(["equal", "percentage"] as const)("%s has none to store", (type) => {
    expect(wire(buildPublishBody(reference(type))).chargeLines.every((l: object) => !("rule" in l))).toBe(true);
  });

  it("switching the split type keeps the lines, their values and rules, and the typed total", () => {
    const s = reference("personal", { type: "setChargeRule", id: "vat", rule: "equally" }, { type: "typeTotal", value: 1100 });
    const back = run(s, { type: "setSplitType", splitType: "equal" }, { type: "setSplitType", splitType: "percentage" }, { type: "setSplitType", splitType: "personal" });
    expect(back).toEqual(s);
  });
});

describe("the body", () => {
  it.each(TYPES)("%s: sends what the form shows", (type) => {
    const s = reference(type, { type: "typeTotal", value: 1100 });
    const shown = computeBill(s);
    for (const body of [buildPublishBody(s), buildDraftBody(s)]) {
      expect(body.totalPrice).toBe(1100);
      expect(body.chargeLines?.map((l) => [l.kind, l.value, l.unit, l.amount])).toEqual([
        ["food_discount", 100, "baht", 100], ["service_charge", 10, "percent", 90], ["vat", 7, "percent", 69.3], ["fee", 40, "baht", 40], ["adjustment", 0.7, "baht", 0.7],
      ]);
      expect(body.participants.map(({ amount, parts }) => ({ amount, parts }))).toEqual(shown.rows.map(({ amount, parts }) => ({ amount, parts })));
    }
  });

  it.each(TYPES)("%s: without a line and without a typed total it has no new field", (type) => {
    for (const s of [dinner(type), run(dinner(type), add("vat")), run(dinner(type), { type: "setAdjustmentRule", rule: "equally" })]) {
      const body = wire(buildPublishBody(s));
      expect(body).not.toHaveProperty("chargeLines");
      expect(body).not.toHaveProperty("wholeBaht");
      expect(body.participants.some((p: object) => "parts" in p)).toBe(false);
    }
  });

  it.each<[SplitType, number[]]>([["personal", [50, 30, 20]], ["percentage", [50, 30, 20]], ["equal", [33.33, 33.34, 33.33]]])(
    "%s: a typed total alone is an adjustment line, with everyone's parts",
    (type, parts) => {
      const body = wire(buildPublishBody(run(dinner(type), { type: "typeTotal", value: 1100 })));
      expect(body.chargeLines).toEqual([{ kind: "adjustment", name: "ปรับยอด", value: 100, unit: "baht", ...(type === "personal" ? { rule: "in_proportion" } : {}), amount: 100 }]);
      expect(body.participants.map((p: { parts: { lines: number[] } }) => p.parts.lines[0])).toEqual(parts);
    },
  );

  it("a typed total whose rule was switched: 100.00 equally is 33.34, 33.33, 33.33", () => {
    const s = run(dinner("personal"), { type: "typeTotal", value: 1100 }, { type: "setAdjustmentRule", rule: "equally" });
    const body = wire(buildPublishBody(s));
    expect(body.chargeLines).toEqual([{ kind: "adjustment", name: "ปรับยอด", value: 100, unit: "baht", rule: "equally", amount: 100 }]);
    expect(body.participants.map((p: { amount: number }) => p.amount)).toEqual([533.34, 333.33, 233.33]);
    // On an equal bill there is no rule to store.
    expect(wire(buildPublishBody(run(s, { type: "setSplitType", splitType: "equal" }))).chargeLines[0]).not.toHaveProperty("rule");
  });

  it("is worked out from the named items only", () => {
    const s = reference("personal", { type: "addItem", id: "i4" }, { type: "updateItem", id: "i4", patch: { price: "999" } });
    expect(buildPublishBody(s).totalPrice).toBe(1099.3);
    expect(buildPublishBody(s).items).toHaveLength(3);
  });

  it("a draft whose percents are not finished keeps its lines and gives nobody parts", () => {
    const s = reference("percentage", { type: "typePercent", localId: "c", text: "" });
    const body = buildDraftBody(s);
    expect(body.chargeLines).toHaveLength(4);
    expect(body.participants.map((p) => p.parts)).toEqual([undefined, undefined, undefined]);
    // The rows typed so far still show their part of 1,099.30.
    expect(shares(s)).toEqual([549.65, 329.79, 0]);
    expect(computeBill(s).percentGap).toBe(219.86);
  });
});

describe("what stops the bill", () => {
  const at = (s: FormState) => formProblems(s).map((p) => p.field);

  it.each([["zero", "1000"], ["below zero", "1500"]])("a discount that takes the Bill total to %s", (_name, text) => {
    const s = run(dinner("personal"), add("food_discount"), ...keys("food_discount", text));
    expect(at(s)).toEqual(["charges"]);
    expect(formProblems(s)[0].message).toContain("ส่วนลด");
    expect(statusPill(s).tone).toBe("bad");
    expect(computeBill(s).total.total).toBe(0);
    expect(shares(s)).toEqual([0, 0, 0]);
    expect(buildDraftBody(s)).toMatchObject({ totalPrice: 0 });
    expect(buildDraftBody(s).participants.every((p) => p.parts === undefined)).toBe(true);
  });

  it("a food discount over the items, though a fee keeps the total above zero", () => {
    const s = run(dinner("equal"), add("food_discount"), ...keys("food_discount", "1010"), add("fee"), ...keys("fee", "40"));
    expect(at(s)).toEqual(["charges"]);
  });

  it("a discount split equally that is more than a person had names the person", () => {
    // 900.00 equally is 300 each; C had 200.
    const s = run(dinner("personal"), add("food_discount"), ...keys("food_discount", "900"), { type: "setChargeRule", id: "food_discount", rule: "equally" });
    expect(formProblems(s)).toMatchObject([{ field: "charges", message: expect.stringContaining("C") }]);
    expect(buildDraftBody(s).participants.map((p) => [p.amount, p.parts])).toEqual([[0, undefined], [0, undefined], [0, undefined]]);
  });

  it("a total over the most a bill can be", () => {
    const s = run(dinner("equal"), add("fee"), ...keys("fee", "999999"));
    expect(at(s)).toEqual(["charges"]);
  });

  it("without a line, items over that most are capped as before", () => {
    const s = run(dinner("equal"), { type: "updateItem", id: "i1", patch: { price: "999999" } });
    expect(at(s)).toEqual([]);
    expect(buildPublishBody(s).totalPrice).toBe(999999.99);
  });

  it("lines before any item: the usual words, not a discount's fault", () => {
    const s = run(dinner("equal"), { type: "removeItem", id: "i3" }, { type: "removeItem", id: "i2" }, { type: "removeItem", id: "i1" }, add("food_discount"), ...keys("food_discount", "50"));
    expect(at(s)).toEqual(["items", "total"]);
    expect(statusPill(s)).toEqual({ tone: "wait", text: "ใส่รายการและราคาก่อน" });
  });

  it("no item has a price: the server keeps none of them, so a fee or a typed total alone is no bill", () => {
    const free = run(dinner("equal"), ...["i1", "i2", "i3"].map((id): FormAction => ({ type: "updateItem", id, patch: { price: "" } })));
    for (const s of [run(free, add("fee"), ...keys("fee", "40")), run(free, { type: "typeTotal", value: 100 })]) {
      expect(formProblems(s)).toEqual([{ field: "items", message: "ต้องมีรายการที่ใส่ราคาแล้วอย่างน้อย 1 รายการ" }]);
      expect(statusPill(s)).toEqual({ tone: "wait", text: "ใส่รายการและราคาก่อน" });
    }
    expect(at(run(dinner("equal"), { type: "updateItem", id: "i1", patch: { price: "" } }, add("fee"), ...keys("fee", "40")))).toEqual([]);
  });

  it("more items than the server keeps, on a bill with lines only", () => {
    expect(MAX_BILL_ITEMS).toBe(MAX_ITEMS);
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, name: `m${i}`, qty: "1", price: "1", assignedTo: [] }));
    expect(at({ ...reference("equal"), items: many(MAX_ITEMS) })).toEqual([]);
    expect(at({ ...reference("equal"), items: many(MAX_ITEMS + 1) })).toEqual(["items"]);
    expect(at({ ...dinner("equal"), items: many(MAX_ITEMS + 1) })).toEqual([]);
  });
});

describe("what keeps the lines", () => {
  it("a line is something typed: leaving asks first", () => {
    const s = run(initialFormState("equal", "a", "i1"), { type: "setOwner", userId: "u-a", name: "A" });
    expect(isDirty(s)).toBe(false);
    expect(isDirty(run(s, add("vat")))).toBe(true);
  });

  it("starting again with the items kept, and an answer of the draft route, keep them, the empty one too", () => {
    const s = reference("personal", { type: "typeCharge", id: "vat", text: "" });
    expect(run(s, { type: "restartKeepingItems" }).lines).toEqual(s.lines);
    expect(run(s, { type: "syncDraft", rows: [{ _id: "p1", kind: "user", userId: "u-a", name: "A" }] }).lines).toEqual(s.lines);
  });

  // The receipt reader's own total never reaches the form (ocrAccept.ts): only the ticked items do.
  it("a scanned receipt replaces the items and drops a typed total: the lines apply to the new items", () => {
    const read: FormAction = { type: "applyRead", title: null, items: [{ id: "r1", name: "Set", qty: "1", price: "500", assignedTo: [] }] };
    const s = reference("equal", { type: "typeTotal", value: 1100 }, read);
    // 500 - 100 = 400; 10% = 40; 7% of 440 = 30.80; 40.
    expect(computeBill(s).total).toEqual({ itemsSum: 500, total: 510.8, typed: false, difference: 0 });
    expect(computeBill(run(dinner("equal"), { type: "typeTotal", value: 1100 }, read)).total).toEqual({ itemsSum: 500, total: 500, typed: false, difference: 0 });
  });
});

// Ticket #90: the presets, and lines under a name of the Owner's own.
const preset = (id: "restaurant" | "delivery", tag = id as string): FormAction => ({ type: "addPreset", preset: id, ids: [`${tag}1`, `${tag}2`] });
const named = (id: string, name: string, lowers = false): FormAction => ({ type: "addCharge", id, charge: namedCharge(name, lowers) });
const cards = (s: FormState) => s.lines.map((l) => [l.kind, l.name, l.value, l.unit]);
const fees = (n: number): FormAction[] => Array.from({ length: n }, (_, i) => named(`f${i}`, `Fee ${i}`));

describe("the presets", () => {
  const SERVICE = ["service_charge", "ค่าบริการ", "10", "percent"], VAT = ["vat", "VAT", "7", "percent"];
  const FEE = ["fee", "ค่าส่ง", "", "baht"], DISCOUNT = ["food_discount", "ส่วนลด", "", "baht"];

  it("ร้านอาหาร is service charge 10% and VAT 7%: 1,000 + 100 + 77 = 1,177", () => {
    const s = run(dinner("personal"), preset("restaurant"));
    expect(cards(s)).toEqual([SERVICE, VAT]);
    expect(computeBill(s).total.total).toBe(1177);
  });

  it("Delivery is a delivery fee and a discount, both empty, which add nothing yet", () => {
    const s = run(dinner("personal"), preset("delivery"));
    expect(cards(s)).toEqual([FEE, DISCOUNT]);
    expect(computeBill(s).total.total).toBe(1000);
    expect(formProblems(s)).toEqual([]);
  });

  it("every value can be changed and every line removed", () => {
    const s = run(dinner("equal"), preset("restaurant"), preset("delivery"), ...keys("restaurant1", "5"), ...keys("restaurant2", "0"), ...keys("delivery1", "40"), ...keys("delivery2", "50"));
    // 950 + 5% (47.50) + 40
    expect(computeBill(s).total.total).toBe(1037.5);
    expect(run(s, ...s.lines.map((l): FormAction => ({ type: "removeCharge", id: l.id }))).lines).toEqual([]);
  });

  it("does not add a line twice, and leaves a value typed before as it is", () => {
    const s = run(dinner("equal"), add("service_charge"), ...keys("service_charge", "5"), preset("restaurant"));
    expect(cards(s)).toEqual([["service_charge", "ค่าบริการ", "5", "percent"], VAT]);
    expect(run(s, preset("restaurant", "again"))).toBe(s);
    expect(cards(run(dinner("equal"), add("food_discount"), ...keys("food_discount", "9"), preset("delivery")))).toEqual([["food_discount", "ส่วนลด", "9", "baht"], FEE]);
  });

  it("fills a card that is there and still empty", () => {
    expect(cards(run(dinner("equal"), add("vat"), preset("restaurant")))).toEqual([VAT, SERVICE]);
  });

  it("goes in whole or not at all when the lines would pass ten", () => {
    const nine = run(dinner("equal"), ...fees(9));
    expect(run(nine, preset("restaurant"))).toBe(nine);
    expect(run(dinner("equal"), ...fees(8), preset("restaurant")).lines).toHaveLength(10);
    // One of the two is there already: the other one fits.
    expect(run(dinner("equal"), add("vat"), ...fees(8), preset("restaurant")).lines).toHaveLength(10);
  });
});

describe("a line the Owner names", () => {
  it("offers the five names of the spec, one of them a discount", () => {
    expect(SUGGESTED_CHARGES.map((c) => [c.name, c.kind, c.unit, c.value])).toEqual([
      ["ค่าแพลตฟอร์ม", "fee", "baht", ""], ["ค่าออเดอร์ขั้นต่ำ", "fee", "baht", ""], ["ค่าบรรจุภัณฑ์", "fee", "baht", ""], ["ทิปพนักงาน/ไรเดอร์", "fee", "baht", ""], ["ส่วนลดค่าส่ง", "fee_discount", "baht", ""],
    ]);
  });

  it("a fee is split equally by default on a by-item bill, and the rule can be switched", () => {
    const s = run(dinner("personal"), named("tip", "ทิปวง"), ...keys("tip", "40"));
    expect(cards(s)).toEqual([["fee", "ทิปวง", "40", "baht"]]);
    expect(computeBill(s).lines).toMatchObject([{ name: "ทิปวง", rule: "equally", amount: 40 }]);
    expect(computeBill(s).rows.map((r) => r.parts?.lines)).toEqual([[13.34], [13.33], [13.33]]);
    expect(computeBill(run(s, { type: "setChargeRule", id: "tip", rule: "in_proportion" })).rows.map((r) => r.parts?.lines)).toEqual([[20], [12], [8]]);
  });

  it.each(TYPES)("%s: a discount larger than the fees takes the fees to zero, never the food", (type) => {
    // The service charge of 100 is no fee in baht: it stays.
    const s = run(dinner(type), add("service_charge"), ...keys("service_charge", "10"), add("fee"), ...keys("fee", "40"), named("off", "ส่วนลดค่าส่ง", true), ...keys("off", "100"));
    const shown = computeBill(s);
    expect(shown.lineAmounts).toEqual({ service_charge: 100, fee: 40, off: -40 });
    expect(shown.total.total).toBe(1100);
    expect(formProblems(s)).toEqual([]);
    for (const row of shown.rows) expect([row.parts!.items, ...row.parts!.lines].reduce((n, a) => n + satang(a), 0)).toBe(satang(row.amount));
    for (const [i, line] of shown.lines.entries()) expect(shown.rows.reduce((n, r) => n + satang(r.parts!.lines[i]), 0)).toBe(satang(line.signedAmount));
    expect(shares(s).reduce((n, a) => n + satang(a), 0)).toBe(110000);
  });

  it("says when a discount on the fees took off less than was typed", () => {
    const s = run(dinner("equal"), named("off", "ส่วนลดค่าส่ง", true), ...keys("off", "100"));
    const cut = (form: FormState) => form.lines.map((l) => isCutToFees(l, computeBill(form).lineAmounts[l.id]));
    expect(computeBill(s).total.total).toBe(1000);
    expect(cut(s)).toEqual([true]);
    expect(cut(run(s, add("fee"), ...keys("fee", "100")))).toEqual([false, false]);
    expect(cut(run(s, { type: "typeCharge", id: "off", text: "" }))).toEqual([false]);
    // A discount on the food that is cut to nothing is a problem of its own.
    expect(cut(run(dinner("equal"), add("food_discount"), ...keys("food_discount", "100")))).toEqual([false]);
  });
});

describe("a discount that takes a person below zero", () => {
  const problem = (s: FormState) => computeBill(s).chargeProblem;
  /** Items of A, B and C; a price of "" is a person without one. */
  const having = (a: string, b: string, c: string) =>
    run(dinner("personal"), ...[a, b, c].map((price, i): FormAction => ({ type: "updateItem", id: `i${i + 1}`, patch: { price } })));
  const rule = (id: string, to: "equally" | "in_proportion"): FormAction => ({ type: "setChargeRule", id, rule: to });
  const fee = (value: string) => [add("fee"), ...keys("fee", value)];
  const off = (value: string) => [named("off", "ส่วนลดค่าส่ง", true), ...keys("off", value)];

  it("on the food, more than the food: the discount on the fees is not at fault", () => {
    const s = run(dinner("equal"), ...fee("900"), ...off("10"));
    expect(problem(s)).toBeNull();
    expect(problem(run(s, add("food_discount"), ...keys("food_discount", "1010")))).toMatchObject({ code: "food_discount_over_items", marked: ["food_discount"] });
  });

  it("in proportion against a fee split equally: A 40 + 30 - 72 = -2, and equally solves it", () => {
    const s = run(having("40", "10", ""), ...fee("90"), ...off("90"), rule("off", "in_proportion"));
    expect(problem(s)).toEqual({ code: "negative_share", marked: ["off"], message: 'ยอดของ A ติดลบ 2.00 บาท กรุณาเปลี่ยนวิธีแบ่ง "ส่วนลดค่าส่ง" เป็นเท่ากัน หรือลดยอดของ "ส่วนลดค่าส่ง"' });
    expect(problem(run(s, rule("off", "equally")))).toBeNull();
  });

  it("equally against a fee in proportion: only that one is marked, a food discount in proportion is innocent", () => {
    // C: 0 + 0 - 0 - 300.
    const s = run(having("500", "300", ""), ...fee("900"), rule("fee", "in_proportion"), add("food_discount"), ...keys("food_discount", "10"), ...off("900"));
    expect(problem(s)).toEqual({ code: "negative_share", marked: ["off"], message: 'ยอดของ C ติดลบ 300.00 บาท กรุณาเปลี่ยนวิธีแบ่ง "ส่วนลดค่าส่ง" เป็นตามสัดส่วน หรือลดยอดของ "ส่วนลดค่าส่ง"' });
    expect(problem(run(s, rule("off", "in_proportion")))).toBeNull();
  });

  it("a food discount equally is at fault, one on the fees split as the fees are is not", () => {
    // C: 200 + 30 - 30 - 300 = -100.
    const s = run(having("500", "300", "200"), ...fee("90"), ...off("90"), add("food_discount"), ...keys("food_discount", "900"), rule("food_discount", "equally"));
    expect(problem(s)).toMatchObject({ marked: ["food_discount"], message: expect.stringContaining('"ส่วนลด" เป็นตามสัดส่วน') });
  });

  it("a typed total too low: no discount is marked, and the ways out are those of the total", () => {
    // 1,000 to 100 equally is -300 each: C 200 - 300 = -100.
    const s = run(having("500", "300", "200"), { type: "typeTotal", value: 100 }, { type: "setAdjustmentRule", rule: "equally" });
    expect(problem(s)).toEqual({ code: "negative_share", marked: [], message: 'ยอดของ C ติดลบ 100.00 บาท กรุณาเปลี่ยนวิธีแบ่ง "ปรับยอด" เป็นตามสัดส่วน หรือใช้ยอดที่คิดได้' });
    // With a small discount beside it, lowering the discount would not help: it is not offered.
    const beside = problem(run(s, add("food_discount"), ...keys("food_discount", "10")));
    expect(beside?.marked).toEqual([]);
    expect(beside?.message).not.toContain("ลดยอดของ");
  });

  it("every way out it names is one: random bills", () => {
    let seed = 90;
    const next = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
    const either = () => (next(2) ? "equally" : "in_proportion") as "equally" | "in_proportion";
    let seen = 0;
    for (let i = 0; i < 400; i++) {
      let s = run(having(String(next(100)), String(next(60)), next(2) ? "" : "5"), ...fee(String(1 + next(200))), rule("fee", either()), ...off(String(1 + next(200))), rule("off", either()));
      if (next(2)) s = run(s, add("food_discount"), ...keys("food_discount", String(1 + next(60))), rule("food_discount", either()));
      if (next(3) === 0) s = run(s, { type: "typeTotal", value: 1 + next(150) }, { type: "setAdjustmentRule", rule: either() });
      const found = problem(s);
      if (found?.code !== "negative_share") continue;
      seen++;
      const flip = (now?: string) => (now === "equally" ? "in_proportion" : "equally") as "equally" | "in_proportion";
      const zero = (ids: string[]) => ids.map((id): FormAction => ({ type: "typeCharge", id, text: "0" }));
      const discounts = s.lines.filter((l) => l.kind !== "fee").map((l) => l.id);
      const [switches] = found.message.match(/เปลี่ยนวิธีแบ่ง.*?(?= หรือ|$)/) ?? [];
      if (switches) {
        const adjusts: FormAction[] = switches.includes('"ปรับยอด"') ? [{ type: "setAdjustmentRule", rule: flip(s.adjustmentRule) }] : [];
        const fixed = run(s, ...found.marked.map((id) => rule(id, flip(s.lines.find((l) => l.id === id)!.rule))), ...adjusts);
        expect(problem(fixed), found.message).toBeNull();
      }
      const reduced = discounts.filter((id) => found.message.split("ลดยอดของ")[1]?.includes(`"${s.lines.find((l) => l.id === id)!.name}"`));
      if (reduced.length) expect(problem(run(s, ...zero(reduced))), found.message).toBeNull();
      if (found.message.endsWith("หรือใช้ยอดที่คิดได้")) expect(problem(run(s, { type: "useItemsTotal" })), found.message).toBeNull();
      expect(found.message).toMatch(/กรุณา(เปลี่ยน|ลด|ใช้)/);
    }
    expect(seen).toBeGreaterThan(30);
  });
});

describe("the name of a line", () => {
  const added = (name: string) => run(dinner("equal"), named("n", name)).lines.map((l) => l.name);

  it("is trimmed, on one line, and never blank", () => {
    expect(added("  ค่าจอดรถ  ")).toEqual(["ค่าจอดรถ"]);
    expect(added("ค่า\r\nจอดรถ\u2028ริมน้ำ")).toEqual(["ค่า จอดรถ ริมน้ำ"]);
    for (const blank of ["", "   ", "\n", "\u200b\u200d", "\u00a0"]) {
      expect(added(blank)).toEqual([]);
      expect(nameProblem([], blank)).toContain("ใส่ชื่อ");
    }
  });

  it("stops at 40 as the server counts them: marks count, an emoji counts as two and is never halved", () => {
    expect(MAX_CHARGE_NAME).toBe(40);
    expect(chargeName("ก".repeat(41))).toBe("ก".repeat(40));
    expect(chargeName("ที่".repeat(14))).toBe("ที่".repeat(13) + "ท");
    expect(chargeName("🍜".repeat(21))).toBe("🍜".repeat(20));
    expect(chargeName("x" + "🍜".repeat(20))).toBe("x" + "🍜".repeat(19));
    // Spaces in front do not use the 40 up.
    expect(added("   " + "ก".repeat(41))).toEqual(["ก".repeat(40)]);
  });

  it.each([["ค่าจอดรถ", " ค่าจอดรถ "], ["Tip", "TIP"], ["ค่าน้ำ", "ค่าน\u0e49\u0e4d\u0e32"], ["a b", "a  b"]])("%s is not added again as %s, as a fee or as a discount", (first, second) => {
    const s = run(dinner("equal"), named("n", first));
    expect(run(s, named("m", second))).toBe(s);
    expect(run(s, named("m", second, true))).toBe(s);
    expect(nameProblem(s.lines, second)).toContain("อยู่แล้ว");
    expect(nameProblem(s.lines, first + "2")).toBe("");
  });

  it.each(["VAT", " vat ", "ค่าบริการ", "ค่าส่ง", "ส่วนลด"])("%s has a button: the name is refused and the sentence points to it", (name) => {
    for (const lowers of [false, true]) {
      const problem = nameProblem([], namedCharge(name, lowers).name);
      expect(problem).toContain("กดปุ่ม");
      expect(problem.toLowerCase()).toContain(name.trim().toLowerCase());
    }
    const s = dinner("equal");
    expect(run(s, named("n", name, true))).toBe(s);
  });

  it("ปรับยอด is the adjustment's: the sentence points to the Bill total", () => {
    expect(nameProblem([], "ปรับยอด")).toContain("ยอดรวมบิล");
    const s = dinner("equal");
    expect(run(s, named("n", "ปรับยอด"))).toBe(s);
  });

  it("a stored draft that holds such a name still gets the real line, from the button and from the preset", () => {
    const old: FormState = { ...dinner("equal"), lines: [{ id: "old", kind: "fee", name: "VAT", value: "70", unit: "baht" }, { id: "off", kind: "fee_discount", name: "ส่วนลด", value: "5", unit: "baht" }] };
    expect(cards(run(old, add("vat"))).at(-1)).toEqual(["vat", "VAT", "", "percent"]);
    expect(cards(run(old, preset("restaurant"))).slice(2)).toEqual([["service_charge", "ค่าบริการ", "10", "percent"], ["vat", "VAT", "7", "percent"]]);
    expect(cards(run(old, preset("delivery"))).slice(2).map((c) => c[0])).toEqual(["fee", "food_discount"]);
    // Still once each.
    const both = run(old, add("vat"));
    expect(run(both, add("vat"))).toBe(both);
  });

  it.each(["\u200b", "\u2800", "\u3164", "\u202e", "\u2061", "\u180e", "\u200d", "\ufeff", "\u00ad", "\ufe0f"])("a character that shows nothing (%j) is no name, and makes no new one", (hidden) => {
    expect(nameProblem([], hidden + " " + hidden)).toContain("ใส่ชื่อ");
    expect(nameProblem([], `ค่า${hidden}ส่ง`)).toContain("กดปุ่ม");
    const s = run(dinner("equal"), named("n", `ค่า${hidden}จอดรถ`));
    expect(s.lines.map((l) => l.name)).toEqual(["ค่าจอดรถ"]);
    expect(run(s, named("m", "ค่าจอดรถ"))).toBe(s);
  });

  it.each(["👨‍👩‍👧", "❤️‍🔥", "🏳️‍🌈", "👩🏽‍🍳", "1️⃣", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"])("%s stays whole", (emoji) => {
    expect(added(`ทิป ${emoji} วง`)).toEqual([`ทิป ${emoji} วง`]);
  });

  it("says when the name was cut, also at 39 characters before an emoji", () => {
    expect(isNameCut("ก".repeat(40))).toBe(false);
    expect(isNameCut("ก".repeat(41))).toBe(true);
    expect(isNameCut("ก".repeat(39) + "🍜")).toBe(true);
    expect(isNameCut("   " + "ก".repeat(40))).toBe(false);
  });
});

describe("the ten lines a bill can have", () => {
  it("no eleventh is added, by any way, until one is removed; an empty card counts", () => {
    expect(MAX_CHARGE_LINES).toBe(10);
    const ten = run(dinner("equal"), ...fees(10));
    expect(ten.lines).toHaveLength(10);
    expect([isFull(ten.lines.slice(1)), isFull(ten.lines)]).toEqual([false, true]);
    for (const more of [add("vat"), named("n", "ค่าจอดรถ"), preset("restaurant"), preset("delivery")]) expect(run(ten, more)).toBe(ten);
    expect(run(ten, { type: "removeCharge", id: "f3" }, add("vat")).lines).toHaveLength(10);
  });

  it("the adjustment of a typed total is not one of them", () => {
    const s = run(dinner("equal"), ...fees(10), ...Array.from({ length: 10 }, (_, i) => keys(`f${i}`, "1")).flat(), { type: "typeTotal", value: 1100 });
    expect(computeBill(s).lines).toHaveLength(11);
    expect(formProblems(s)).toEqual([]);
  });

  it("says why nothing more, or a preset, can be added", () => {
    const at = (n: number) => roomNote(run(dinner("equal"), ...fees(n)).lines);
    expect(at(8)).toBe("");
    expect(at(9)).toContain("ร้านอาหาร");
    expect(at(9)).toContain("Delivery");
    expect(at(10)).toContain("10 บรรทัด");
    // With VAT there, ร้านอาหาร needs one line only.
    const s = run(dinner("equal"), add("vat"), ...fees(8));
    expect(roomNote(s.lines)).not.toContain("ร้านอาหาร");
    expect(withPreset(s.lines, PRESETS[0], ["x", "y"])).toHaveLength(10);
  });
});

// Ticket #91: every Share but the Owner's in whole baht.
describe("whole baht", () => {
  const whole = (on = true): FormAction => ({ type: "setWholeBaht", on });
  const roundings = (s: FormState) => computeBill(s).rows.map((r) => r.parts?.rounding);
  const prices = (...list: string[]) => list.map((price, i): FormAction => ({ type: "updateItem", id: `i${i + 1}`, patch: { price } }));

  it("is off until the Owner turns it on", () => {
    expect(initialFormState("equal", "a", "i1").wholeBaht).toBe(false);
    expect(run(dinner("equal"), whole()).wholeBaht).toBe(true);
    expect(run(dinner("equal"), whole(), whole(false))).toEqual(dinner("equal"));
  });

  // By hand from REFERENCE: B and C to the nearest baht, A what is left of 1,099.30.
  it.each<[SplitType, number[], number[]]>([
    ["personal", [543.3, 331, 225], [0.31, -0.12, -0.19]],
    ["percentage", [549.3, 330, 220], [-0.35, 0.21, 0.14]],
    ["equal", [367.3, 366, 366], [0.86, -0.43, -0.43]],
  ])("%s: the reference case, its parts and its body; the Bill total stays 1,099.30", (type, want, rounding) => {
    const s = reference(type, whole());
    const shown = computeBill(s);
    expect([shown.total.total, shares(s), roundings(s)]).toEqual([1099.3, want, rounding]);
    expect(shown.rows.map((r) => [r.parts?.items, r.parts?.lines])).toEqual(REFERENCE[type].map(([, items, lines]) => [items, lines]));
    expect(formProblems(s)).toEqual([]);
    for (const body of [buildPublishBody(s), buildDraftBody(s)]) {
      expect(body).toMatchObject({ wholeBaht: true, totalPrice: 1099.3 });
      expect(body.participants.map(({ amount, parts }) => [amount, parts?.rounding])).toEqual(want.map((amount, i) => [amount, rounding[i]]));
    }
  });

  it("without a line: 100.00 over three is 34, 33, 33, sent with parts and an empty list of lines", () => {
    const s = run(dinner("equal"), ...prices("50", "30", "20"), whole());
    expect([shares(s), roundings(s)]).toEqual([[34, 33, 33], [0.66, -0.33, -0.33]]);
    expect(wire(buildPublishBody(s))).toMatchObject({ wholeBaht: true, chargeLines: [], participants: [{ amount: 34, parts: { items: 33.34, lines: [], rounding: 0.66 } }, {}, {}] });
  });

  it("off, the body does not name it, with lines or without", () => {
    for (const s of [dinner("equal"), reference("equal"), run(reference("equal"), whole(), whole(false))]) expect(wire(buildPublishBody(s))).not.toHaveProperty("wholeBaht");
  });

  it("stays on when the split type changes, a receipt is read, the draft is lost or the total is typed", () => {
    const s = reference("personal", whole());
    const read: FormAction = { type: "applyRead", title: null, items: [{ id: "r1", name: "Set", qty: "1", price: "500", assignedTo: [] }] };
    for (const action of [{ type: "setSplitType", splitType: "equal" }, read, { type: "restartKeepingItems" }, { type: "typeTotal", value: 1100 }, { type: "useItemsTotal" }] as FormAction[]) expect(run(s, action).wholeBaht).toBe(true);
    expect(shares(run(s, { type: "typeTotal", value: 1100 }))).toEqual([544, 331, 225]);
  });

  it("that takes the Owner below zero is said under the switch, with the way out, and stops the bill", () => {
    // 0.53, 0.54, 0.53: B and C at 1.00 leave A -0.40.
    const s = run(dinner("personal"), ...prices("0.53", "0.54", "0.53"), whole());
    expect(formProblems(s)).toEqual([{ field: "wholeBaht", message: expect.stringContaining("0.40") }]);
    expect(statusPill(s).tone).toBe("bad");
    expect(buildDraftBody(s).participants.every((p) => p.parts === undefined)).toBe(true);
    expect(formProblems(run(s, whole(false)))).toEqual([]);
  });

  it("that takes a Share to 0 opens, and says who then pays nothing; never the Owner", () => {
    const zero = (s: FormState) => roundedToZero(computeBill(s), s.ownerKey);
    // C's 0.49 is 0.00; A gets it.
    const s = run(dinner("personal"), ...prices("500", "300", "0.49"), whole());
    expect([shares(s), zero(s), formProblems(s)]).toEqual([[500.49, 300, 0], ["C"], []]);
    // 0.50 is 1.00; a person with nothing has nothing rounded; off, nobody.
    expect(zero(run(s, ...prices("500", "300", "0.5")))).toEqual([]);
    expect(zero(run(s, ...prices("500", "300", "")))).toEqual([]);
    expect(zero(run(s, whole(false)))).toEqual([]);
    // A has 0.40, B 0.60 to 1.00: A is at 0.
    const owner = run(dinner("personal"), ...prices("0.4", "0.6", "7"), whole());
    expect([shares(owner), zero(owner)]).toEqual([[0, 1, 7], []]);
  });

  it("a discount that takes a person below zero still names its way out", () => {
    // 900.00 equally is 300 each; C had 200.
    const rule: FormAction = { type: "setChargeRule", id: "food_discount", rule: "equally" };
    const s = run(dinner("personal"), add("food_discount"), ...keys("food_discount", "900"), rule);
    expect(formProblems(run(s, whole()))).toEqual(formProblems(s));
    // Also where the way out leaves a rounding that is a problem of its own: the discount in proportion
    // gives 0.40, 0.50 and 0.50 back, and B and C at 1.00 take A to -0.60.
    const small = run(dinner("personal"), ...prices("0.4", "0.5", "0.5"), add("fee"), ...keys("fee", "90"), named("off", "ลดค่าส่ง", true), ...keys("off", "90"), { type: "setChargeRule", id: "fee", rule: "in_proportion" });
    expect(formProblems(small)[0].message).toContain('"ลดค่าส่ง" เป็นตามสัดส่วน');
    expect(formProblems(run(small, whole()))).toEqual(formProblems(small));
    expect(formProblems(run(small, whole(), { type: "setChargeRule", id: "off", rule: "in_proportion" })).map((p) => p.field)).toEqual(["wholeBaht"]);
  });

  it("the most items a bill keeps hold for it too", () => {
    const many = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ id: `m${i}`, name: `m${i}`, qty: "1", price: "1", assignedTo: [] }));
    expect(formProblems({ ...dinner("equal"), items: many, wholeBaht: true }).map((p) => p.field)).toEqual(["items"]);
  });
});
