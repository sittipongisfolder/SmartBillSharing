import { describe, expect, it } from "vitest";
import { MAX_ITEMS } from "@/lib/billParticipants";
import type { ChargeInputKind } from "@/lib/charges";
import { QUICK_CHARGES, chargeText } from "./charges";
import { formProblems, formReducer, initialFormState, isDirty, statusPill, type FormAction, type FormState } from "./formState";
import { MAX_BILL_ITEMS, buildDraftBody, buildPublishBody, computeBill, type SplitType } from "./index";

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
