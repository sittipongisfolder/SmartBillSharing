import { describe, expect, it } from "vitest";
import { computeBill } from "@/lib/createBill/shares";
import type { PercentEntry, SplitType } from "@/lib/createBill/types";
import {
  MAX_CHARGE_LINES,
  MAX_CHARGE_NAME,
  calculateCharges,
  type ChargeInputKind,
  type ChargeItem,
  type ChargeLineInput,
  type ChargesInput,
  type ChargesProblem,
  type ChargesResult,
  type SplitRule,
} from "@/lib/charges";

// Expected amounts come from spec #86 or are worked by hand beside the case,
// never taken from the module.
type Done = Extract<ChargesResult, { ok: true }>;

const satang = (baht: number) => Math.round(baht * 100);
const sum = (amounts: number[]) => amounts.reduce((s, a) => s + satang(a), 0);

/** The sums every result must keep, to the satang. */
function expectSums(result: Done) {
  const { participants, lines } = result;
  expect(sum(participants.map((p) => p.items)), "items").toBe(satang(result.itemsTotal));
  lines.forEach((line, index) => {
    expect(sum(participants.map((p) => p.lines[index])), `line ${index}`).toBe(satang(line.signedAmount));
  });
  for (const p of participants) {
    expect(p.lines).toHaveLength(lines.length);
    expect(p.items, `items of ${p.key}`).toBeGreaterThanOrEqual(0);
    expect(sum([p.items, ...p.lines, p.rounding ?? 0]), `parts of ${p.key}`).toBe(satang(p.share));
  }
  expect(sum(participants.map((p) => p.rounding ?? 0)), "rounding").toBe(0);
  expect(sum(participants.map((p) => p.share)), "Shares").toBe(satang(result.billTotal));
  expect(sum([result.itemsTotal, ...lines.map((l) => l.signedAmount)]), "total").toBe(satang(result.billTotal));
}

function calculate(input: ChargesInput): Done {
  const result = calculateCharges(input);
  if (!result.ok) throw new Error(`expected a result, got ${JSON.stringify(result.problems)}`);
  expectSums(result);
  return result;
}

function problems(input: ChargesInput): ChargesProblem[] {
  const result = calculateCharges(input);
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.problems;
}

const line = (
  kind: ChargeInputKind,
  value: string | number,
  unit: "percent" | "baht",
  rule?: SplitRule,
): ChargeLineInput => ({ kind, name: kind, value, unit, ...(rule ? { rule } : {}) });

const discount100 = line("food_discount", 100, "baht");
const service10 = line("service_charge", 10, "percent");
const vat7 = line("vat", 7, "percent");
const fee40 = line("fee", 40, "baht");
const referenceLines = [discount100, service10, vat7, fee40];

const item = (price: number, ...assignedTo: string[]): ChargeItem => ({ price, assignedTo });
const pct = (percent: number): PercentEntry => ({ mode: "percent", percent, amount: "" });
const baht = (amount: number): PercentEntry => ({ mode: "amount", percent: "", amount });

/** A (Owner) 500.00, B 300.00, C 200.00, by item. */
function input(over: Partial<ChargesInput> = {}): ChargesInput {
  return {
    splitType: "personal",
    items: [item(500, "A"), item(300, "B"), item(200, "C")],
    lines: [],
    typedTotal: null,
    participants: [{ key: "A" }, { key: "B" }, { key: "C" }],
    ownerKey: "A",
    wholeBaht: false,
    ...over,
  };
}

const shares = (result: Done) => result.participants.map((p) => p.share);
const part = (result: Done, index: number) => result.participants.map((p) => p.lines[index]);

describe("the reference case of spec #86", () => {
  it("gives line amounts 100.00, 90.00, 69.30, 40.00 and a Bill total of 1,099.30", () => {
    const result = calculate(input({ lines: referenceLines }));
    expect(result.lines.map((l) => l.amount)).toEqual([100, 90, 69.3, 40]);
    expect(result.lines.map((l) => l.signedAmount)).toEqual([-100, 90, 69.3, 40]);
    expect(result.itemsTotal).toBe(1000);
    expect(result.billTotal).toBe(1099.3);
  });

  it("by item gives A 542.99, B 331.12, C 225.19 with their parts", () => {
    const result = calculate(input({ lines: referenceLines }));
    expect(result.participants).toEqual([
      { key: "A", items: 500, lines: [-50, 45, 34.65, 13.34], share: 542.99 },
      { key: "B", items: 300, lines: [-30, 27, 20.79, 13.33], share: 331.12 },
      { key: "C", items: 200, lines: [-20, 18, 13.86, 13.33], share: 225.19 },
    ]);
  });

  it("whole baht gives B 331.00, C 225.00, A 543.30 with rounding +0.31, -0.12, -0.19", () => {
    const result = calculate(input({ lines: referenceLines, wholeBaht: true }));
    expect(shares(result)).toEqual([543.3, 331, 225]);
    expect(result.participants.map((p) => p.rounding)).toEqual([0.31, -0.12, -0.19]);
    expect(result.billTotal).toBe(1099.3);
  });
});

describe("how a line's amount is worked out", () => {
  const one = (l: ChargeLineInput) => {
    const result = calculate(input({ lines: [l] }));
    return [result.lines[0].amount, result.billTotal];
  };

  it("each kind alone on items of 1,000.00", () => {
    expect(one(service10)).toEqual([100, 1100]); // 10% of 1,000
    expect(one(vat7)).toEqual([70, 1070]); // 7% of 1,000
    expect(one(fee40)).toEqual([40, 1040]);
    expect(one(discount100)).toEqual([100, 900]);
    expect(one(line("food_discount", 15, "percent"))).toEqual([150, 850]); // 15% of 1,000
    expect(one(line("fee_discount", 20, "baht"))).toEqual([0, 1000]); // no fee to lower
  });

  it("the order of the list changes neither the amounts nor the total", () => {
    const result = calculate(input({ lines: [fee40, vat7, service10, discount100] }));
    expect(result.lines.map((l) => l.amount)).toEqual([40, 69.3, 90, 100]);
    expect(result.billTotal).toBe(1099.3);
  });

  it("two percent discounts are each a percent of the Items total", () => {
    // 10% and 5% of 1,000 = 100 + 50; service charge 10% of 850 = 85; total 935
    const lines = [line("food_discount", 10, "percent"), line("food_discount", 5, "percent"), service10];
    const result = calculate(input({ lines }));
    expect(result.lines.map((l) => l.amount)).toEqual([100, 50, 85]);
    expect(result.billTotal).toBe(935);
  });

  it("rounds half a satang up", () => {
    // 7% of 10.50 = 0.735; 7.35% of 10.00 = 0.735
    expect(calculate(input({ items: [item(10.5, "A")], lines: [vat7] })).lines[0].amount).toBe(0.74);
    expect(
      calculate(input({ items: [item(10, "A")], lines: [line("vat", "7.35", "percent")] })).lines[0].amount,
    ).toBe(0.74);
  });

  it("a discount on the fees larger than the fees takes them to zero and no further", () => {
    const result = calculate(input({ lines: [fee40, line("fee_discount", 60, "baht")] }));
    expect(result.lines[1]).toMatchObject({ value: 60, amount: 40, signedAmount: -40 });
    expect(result.billTotal).toBe(1000);
    expect(shares(result)).toEqual([500, 300, 200]);
  });

  it("several fee discounts together stop at the fees", () => {
    // fees 40 + 10 = 50; the first takes 30, the second only the 20 left
    const lines = [
      line("fee_discount", 30, "baht"),
      fee40,
      line("fee_discount", 30, "baht"),
      line("fee", 10, "baht"),
    ];
    expect(calculate(input({ lines })).lines.map((l) => l.amount)).toEqual([30, 40, 20, 10]);
  });

  it('"10", "10.00", "10." and 10 are the same rate', () => {
    for (const typed of ["10", "10.00", "10.", 10]) {
      const result = calculate(input({ lines: [line("service_charge", typed, "percent")] }));
      expect(result.lines[0]).toMatchObject({ value: 10, amount: 100 });
    }
  });

  it("a line of 0 is kept and adds nothing", () => {
    const result = calculate(input({ lines: [line("vat", 0, "percent"), line("fee", "0", "baht")] }));
    expect(result.lines.map((l) => l.amount)).toEqual([0, 0]);
    expect(shares(result)).toEqual([500, 300, 200]);
  });
});

describe("Split rule, by item", () => {
  it("defaults: in proportion, but equally for a fee and a discount on the fees", () => {
    const lines = [...referenceLines, line("fee_discount", 10, "baht")];
    const result = calculate(input({ lines, typedTotal: 1100 }));
    expect(result.lines.map((l) => [l.kind, l.rule])).toEqual([
      ["food_discount", "in_proportion"],
      ["service_charge", "in_proportion"],
      ["vat", "in_proportion"],
      ["fee", "equally"],
      ["fee_discount", "equally"],
      ["adjustment", "in_proportion"],
    ]);
    // 10.00 / 3 = 3.33 each, the spare satang to the first person
    expect(part(result, 4)).toEqual([-3.34, -3.33, -3.33]);
  });

  it("a switched line follows the other rule", () => {
    // service charge 9% = 90, equally 30 each; fee 40 at 5:3:2 = 20, 12, 8
    const lines = [line("service_charge", 9, "percent", "equally"), line("fee", 40, "baht", "in_proportion")];
    const result = calculate(input({ lines }));
    expect(part(result, 0)).toEqual([30, 30, 30]);
    expect(part(result, 1)).toEqual([20, 12, 8]);
    expect(shares(result)).toEqual([550, 342, 238]);
  });

  it("equally counts a person with no item, who gets none of a line in proportion", () => {
    // items A 100, C 50; service charge 10% = 15: 10, 0, 5; fee 40: 13.34, 13.33, 13.33
    const result = calculate(input({ items: [item(100, "A"), item(50, "C")], lines: [service10, fee40] }));
    expect(part(result, 0)).toEqual([10, 0, 5]);
    expect(part(result, 1)).toEqual([13.34, 13.33, 13.33]);
    expect(shares(result)).toEqual([123.34, 13.33, 68.33]);
  });

  it("an item nobody on the bill was picked for is the Owner's, with its service charge", () => {
    // B (Owner) 100 for nobody + 40 for a person since removed; A 60; 10% of 200 = 20: 6 and 14
    const items = [item(100), item(40, "gone"), item(60, "A")];
    const result = calculate(input({ items, lines: [service10], ownerKey: "B" }));
    expect(part(result, 0)).toEqual([6, 14, 0]);
    expect(shares(result)).toEqual([66, 154, 0]);
  });

  it("the largest fraction gets the spare satang, not the first person", () => {
    // 1.00 at 1:2 = 33.33.. and 66.66.. satang: the second has the larger fraction
    const result = calculate(
      input({ items: [item(100, "A"), item(200, "B")], lines: [line("fee", 1, "baht", "in_proportion")] }),
    );
    expect(part(result, 0)).toEqual([0.33, 0.67, 0]);
  });

  it("when no item has a price, a line in proportion is the Owner's, as the difference is today", () => {
    const result = calculate(input({ items: [item(0, "A")], typedTotal: 50, ownerKey: "B" }));
    expect(shares(result)).toEqual([0, 50, 0]);
  });
});

describe("equal and percent bills", () => {
  it("equal: every line is split equally, spare satang in the bill's order, with no rule stored", () => {
    // items 90: 30 each; service charge 10% = 9: 3 each; fee 40: 13.34, 13.33, 13.33
    const lines = [line("service_charge", 10, "percent", "in_proportion"), fee40];
    const result = calculate(input({ splitType: "equal", items: [item(90, "C")], lines }));
    expect(part(result, 0)).toEqual([3, 3, 3]);
    expect(part(result, 1)).toEqual([13.34, 13.33, 13.33]);
    expect(shares(result)).toEqual([46.34, 46.33, 46.33]);
    expect(result.lines.map((l) => l.rule)).toEqual([null, null]);
  });

  const people = (...entries: PercentEntry[]) =>
    entries.map((percent, index) => ({ key: "ABCDEFGHIJ"[index], percent }));

  it("percent: every line follows each person's percent", () => {
    // 50/30/20 of 1,000, -100, 90, 69.30 and 40
    const result = calculate(
      input({ splitType: "percentage", lines: referenceLines, participants: people(pct(50), pct(30), pct(20)) }),
    );
    expect(part(result, 3)).toEqual([20, 12, 8]);
    expect(shares(result)).toEqual([549.65, 329.79, 219.86]);
    expect(result.lines.every((l) => l.rule === null)).toBe(true);
  });

  it("percent with nothing typed by anybody: split equally", () => {
    const result = calculate(input({ splitType: "percentage", items: [item(90)], lines: [fee40] }));
    expect(shares(result)).toEqual([43.34, 43.33, 43.33]);
  });

  it("a person typed in baht keeps that amount as their Share, lines included", () => {
    // Bill total 1,100. The fee of 100 at 100:1000 = 9.09 and 90.91; the items are the rest.
    const result = calculate(
      input({ splitType: "percentage", lines: [line("fee", 100, "baht")], participants: people(baht(100), baht(1000)) }),
    );
    expect(result.participants).toEqual([
      { key: "A", items: 90.91, lines: [9.09], share: 100 },
      { key: "B", items: 909.09, lines: [90.91], share: 1000 },
    ]);
  });

  it("items too small to follow the percents keep today's Shares of the Bill total", () => {
    // Ten people at 10% of 100.05 = 10.005, so 10.01 each and 9.96 for the last, as today.
    // 10% of the items alone (0.05) is half a satang each, which cannot be rounded to a sum of 0.05.
    const result = calculate(
      input({
        splitType: "percentage",
        items: [item(0.05)],
        lines: [line("fee", 100, "baht")],
        participants: people(...Array.from({ length: 10 }, () => pct(10))),
      }),
    );
    expect(shares(result)).toEqual([...Array.from({ length: 9 }, () => 10.01), 9.96]);
  });

  it("a Share of a satang beside many lines has no negative items part", () => {
    // Bill total 10.00. A fee of 4.50 at 1:505:494 satang = 0.45, 227.25, 222.30: the spare satang
    // is A's. A's Share of 0.01 can carry it once; the second time C has the next fraction.
    const lines = [line("fee", 4.5, "baht"), line("fee", 4.5, "baht")];
    const participants = people(baht(0.01), baht(5.05), baht(4.94));
    const result = calculate(input({ splitType: "percentage", items: [item(1)], lines, participants }));
    expect(result.participants).toEqual([
      { key: "A", items: 0, lines: [0.01, 0], share: 0.01 },
      { key: "B", items: 0.51, lines: [2.27, 2.27], share: 5.05 },
      { key: "C", items: 0.49, lines: [2.22, 2.23], share: 4.94 },
    ]);
  });

  it("percents that do not reach the Bill total are a problem, with the amount left", () => {
    // 80% of 1,100 leaves 220
    const over = { splitType: "percentage" as const, lines: [service10] };
    expect(problems(input({ ...over, participants: people(pct(50), pct(30)) }))).toEqual([
      { code: "percent_gap", amount: 220 },
    ]);
    expect(problems(input({ ...over, participants: people(pct(50), pct(70)) }))).toEqual([
      { code: "percent_gap", amount: -220 },
    ]);
  });

  it("a person with nothing typed while others have is a problem", () => {
    const participants = [...people(pct(100)), { key: "B" }];
    expect(problems(input({ splitType: "percentage", participants }))).toEqual([{ code: "percent_missing" }]);
  });
});

describe("a typed Bill total", () => {
  it("above the computed one adds an adjustment, in proportion", () => {
    // 1,000 + 100 = 1,100; typed 1,101: +1.00 at 5:3:2
    const result = calculate(input({ lines: [service10], typedTotal: 1101 }));
    expect(result.lines[1]).toEqual({
      kind: "adjustment",
      name: "ปรับยอด",
      value: 1,
      unit: "baht",
      rule: "in_proportion",
      amount: 1,
      signedAmount: 1,
    });
    expect(shares(result)).toEqual([550.5, 330.3, 220.2]);
  });

  it("below the computed one adds a negative adjustment", () => {
    const result = calculate(input({ lines: [service10], typedTotal: 1099 }));
    expect(result.lines[1]).toMatchObject({ kind: "adjustment", amount: -1, signedAmount: -1 });
    expect(shares(result)).toEqual([549.5, 329.7, 219.8]);
  });

  it("with no line sent, the Shares are the create form's of today and the adjustment is the rest", () => {
    // 600.00 over four = 150.00 each. The items 599.50 = 149.88, 149.88, 149.87, 149.87.
    const participants = ["A", "B", "C", "D"].map((key) => ({ key }));
    const result = calculate(input({ splitType: "equal", items: [item(599.5)], typedTotal: 600, participants }));
    expect(shares(result)).toEqual([150, 150, 150, 150]);
    expect(result.lines).toMatchObject([{ kind: "adjustment", amount: 0.5 }]);
    expect(part(result, 0)).toEqual([0.12, 0.12, 0.13, 0.13]);
    // One line sent, even of 0: each line is split as a whole again.
    const lines = [line("fee", 0, "baht")];
    expect(
      shares(calculate(input({ splitType: "equal", items: [item(599.5)], typedTotal: 600, participants, lines }))),
    ).toEqual([150.01, 150.01, 149.99, 149.99]);
  });

  it("equal to the computed one adds none", () => {
    expect(calculate(input({ lines: referenceLines, typedTotal: 1099.3 })).lines).toHaveLength(4);
  });

  it("the adjustment's rule can be switched", () => {
    const result = calculate(input({ typedTotal: 1003, adjustmentRule: "equally" }));
    expect(part(result, 0)).toEqual([1, 1, 1]);
  });

  it("on ten lines the adjustment is not counted against the limit", () => {
    // ten fees of 1.01 on 200: 0.51 and 0.50 each time; the typed 212.10 adds 2.00, 1.00 each
    const result = calculate(
      input({
        splitType: "equal",
        items: [item(200)],
        participants: [{ key: "A" }, { key: "B" }],
        lines: Array.from({ length: 10 }, () => line("fee", 1.01, "baht")),
        typedTotal: 212.1,
      }),
    );
    expect(result.lines).toHaveLength(11);
    expect(shares(result)).toEqual([106.1, 106]);
  });
});

describe("whole baht", () => {
  const equal = (total: number, count: number, ownerKey: string) =>
    input({
      splitType: "equal",
      items: [item(total)],
      participants: ["A", "B", "C"].slice(0, count).map((key) => ({ key })),
      ownerKey,
      wholeBaht: true,
    });

  it("the Owner gains, wherever they stand in the list", () => {
    // 33.34, 33.33, 33.33 -> A 33, C 33, and B (Owner) 34
    const result = calculate(equal(100, 3, "B"));
    expect(shares(result)).toEqual([33, 34, 33]);
    expect(result.participants.map((p) => p.rounding)).toEqual([-0.34, 0.67, -0.33]);
  });

  it("the Owner loses, and half a baht rounds up", () => {
    expect(shares(calculate(equal(3.2, 2, "A")))).toEqual([1.2, 2]); // 1.60 each -> B 2.00
    expect(shares(calculate(equal(3, 2, "A")))).toEqual([1, 2]); // 1.50 each -> B 2.00
  });

  it("on a percent bill", () => {
    // 60% and 40% of 101 = 60.60 and 40.40 -> B 40, A 61
    const participants = [
      { key: "A", percent: pct(60) },
      { key: "B", percent: pct(40) },
    ];
    expect(shares(calculate(input({ splitType: "percentage", items: [item(101)], participants, wholeBaht: true })))).toEqual([61, 40]);
  });

  it("off, there is no rounding part", () => {
    expect(calculate(input()).participants.every((p) => !("rounding" in p))).toBe(true);
  });

  it("a rounding that takes the Owner below zero is a problem", () => {
    // 1.60 over three: 0.54, 0.53, 0.53 -> B 1, C 1, the Owner -0.40
    expect(problems(equal(1.6, 3, "A"))).toEqual([
      { code: "rounding_negative_owner", participantKey: "A", amount: -0.4 },
    ]);
  });
});

describe("a discount's spare satang go to people whose Share can carry them", () => {
  // Fees 25 and 10: 8.34, 8.33, 8.33 and 3.34, 3.33, 3.33, so 11.68, 11.66, 11.66.
  // 35.00 off is 11.66 each and two spare satang: B has only 11.66, so A and C take them.
  const items = [item(100, "A"), item(100, "C")];
  const fees = [line("fee", 25, "baht"), line("fee", 10, "baht")];

  it.each([35, 60])("a fee discount of %d takes a person with no item to 0.00, not below", (off) => {
    const lines = [...fees, line("fee_discount", off, "baht")];
    const result = calculate(input({ items, lines }));
    expect(part(result, 2)).toEqual([-11.67, -11.66, -11.67]);
    expect(shares(result)).toEqual([100.01, 0, 99.99]);
    expect(shares(calculate(input({ items, lines, wholeBaht: true })))).toEqual([100, 0, 100]);
  });

  it("also when the discount stands first, and when whole satang must move", () => {
    const first = [line("fee_discount", 35, "baht"), ...fees];
    expect(shares(calculate(input({ items, lines: first })))).toEqual([100.01, 0, 99.99]);
    // Three fees of 0.01 are all A's; 0.03 off would be 0.01 each, but B and C have nothing.
    const lines = [...Array.from({ length: 3 }, () => line("fee", 0.01, "baht")), line("fee_discount", 0.03, "baht")];
    const result = calculate(input({ items: [item(100, "A")], lines }));
    expect(part(result, 3)).toEqual([-0.03, 0, 0]);
  });

  it("a discount in proportion takes its part before an equal one, whatever the list's order", () => {
    // B gets the three fees of 0.01. The 1.00 off the food can only be A's, so A has nothing left
    // for the 0.02 off the fees, and B carries both satang.
    const lines = [
      ...Array.from({ length: 3 }, () => line("fee", 0.01, "baht")),
      line("fee_discount", 0.02, "baht"),
      line("food_discount", 100, "percent"),
    ];
    const participants = [{ key: "B" }, { key: "A" }];
    expect(shares(calculate(input({ items: [item(1, "A")], lines, participants })))).toEqual([0.01, 0]);
  });

  it("an equal bill never ends below zero over rounding", () => {
    // 0.04 over three: 0.02, 0.01, 0.01; the three discounts of 0.01 cannot all be A's
    const lines = Array.from({ length: 3 }, () => line("food_discount", 0.01, "baht"));
    expect(shares(calculate(input({ splitType: "equal", items: [item(0.04)], lines })))).toEqual([0, 0, 0.01]);
  });
});

describe("amounts beside a problem", () => {
  const reference = { itemsTotal: 1000, billTotal: 1099.3 };

  it("a split that fails still gives the line amounts and the totals", () => {
    const gap = calculateCharges(
      input({ splitType: "percentage", lines: referenceLines, participants: [{ key: "A", percent: pct(50) }, { key: "B", percent: pct(30) }] }),
    );
    expect(gap).toMatchObject({ ok: false, problems: [{ code: "percent_gap" }], ...reference });
    expect(gap.lines?.map((l) => l.amount)).toEqual([100, 90, 69.3, 40]);
    for (const over of [{ participants: [] }, { ownerKey: "X" }]) {
      expect(calculateCharges(input({ lines: referenceLines, ...over }))).toMatchObject({ ok: false, ...reference });
    }
  });

  it("a Bill total of zero or below still shows what each line comes to", () => {
    const result = calculateCharges(input({ lines: [line("food_discount", 100, "percent")] }));
    expect(result).toMatchObject({ ok: false, itemsTotal: 1000, billTotal: 0, lines: [{ amount: 1000 }] });
  });

  it("an input the lines depend on leaves them out", () => {
    const bad: Partial<ChargesInput>[] = [
      { lines: [line("vat", 101, "percent")] },
      { items: [item(-1)] },
      { typedTotal: Number.NaN },
    ];
    for (const over of bad) {
      const result = calculateCharges(input(over));
      expect(Object.keys(result).sort()).toEqual(["ok", "problems"]);
    }
  });
});

describe("the input guard", () => {
  const raw = (over: object) => problems({ ...input(), ...over } as unknown as ChargesInput);

  it("a person's percent that is not a number from 0 to 100, or an amount that is not money", () => {
    for (const percent of [Number.NaN, -5, 100.01, Number.POSITIVE_INFINITY, "50", null]) {
      const participants = [{ key: "A", percent: { mode: "percent", percent, amount: "" } }, { key: "B" }];
      expect(raw({ splitType: "percentage", participants }), String(percent)).toEqual([
        { code: "participant_percent", participantKey: "A" },
      ]);
    }
    for (const amount of [Number.NaN, -5, 1.005, "50"]) {
      const participants = [{ key: "A" }, { key: "B", percent: { mode: "amount", percent: "", amount } }];
      expect(raw({ splitType: "percentage", participants }), String(amount)).toEqual([
        { code: "participant_percent", participantKey: "B" },
      ]);
    }
    for (const percent of [null, "50", { mode: "share", percent: 50, amount: "" }]) {
      expect(raw({ splitType: "percentage", participants: [{ key: "A", percent }] })).toEqual([
        { code: "participant_percent", participantKey: "A" },
      ]);
    }
  });

  it("an unknown split type or a field of the wrong shape", () => {
    expect(problems(null as unknown as ChargesInput)).toEqual([{ code: "malformed", field: "input" }]);
    for (const splitType of ["custom", undefined, "toString"]) {
      expect(raw({ splitType })).toEqual([{ code: "malformed", field: "splitType" }]);
    }
    expect(raw({ items: null })).toEqual([{ code: "malformed", field: "items" }]);
    expect(raw({ lines: "x" })).toEqual([{ code: "malformed", field: "lines" }]);
    expect(raw({ participants: undefined })).toEqual([{ code: "malformed", field: "participants" }]);
    expect(raw({ wholeBaht: "false" })).toEqual([{ code: "malformed", field: "wholeBaht" }]);
    expect(raw({ typedTotal: "1000" })).toEqual([{ code: "typed_total" }]);
    expect(raw({ typedTotal: undefined })).toEqual([{ code: "typed_total" }]);
  });

  it("a line, an item or a person of the wrong shape, named by its place", () => {
    expect(raw({ lines: [fee40, null] })).toEqual([{ code: "line_malformed", lineIndex: 1 }]);
    expect(raw({ lines: [{ kind: "fee", value: 1, unit: "baht" }] })).toEqual([{ code: "line_malformed", lineIndex: 0 }]);
    expect(raw({ lines: [{ ...fee40, value: [40] }] })).toEqual([{ code: "line_baht", lineIndex: 0 }]);
    for (const bad of [null, { price: 5 }, { price: 5, assignedTo: "A" }, { price: 5, assignedTo: [7] }]) {
      expect(raw({ items: [item(5, "A"), bad] })).toEqual([{ code: "item_malformed", itemIndex: 1 }]);
    }
    expect(raw({ items: [{ price: "5", assignedTo: [] }] })).toEqual([{ code: "item_price", itemIndex: 0 }]);
    for (const bad of [null, {}, { key: 7 }, { key: "" }]) {
      expect(raw({ participants: [{ key: "A" }, bad] })).toEqual([{ code: "participant_malformed", participantIndex: 1 }]);
    }
  });

  it("the limits are exported for the form", () => {
    expect([MAX_CHARGE_LINES, MAX_CHARGE_NAME]).toEqual([10, 40]);
  });
});

describe("problems instead of a wrong amount", () => {
  it("a Bill total of zero or below", () => {
    expect(problems(input({ lines: [line("food_discount", 100, "percent")] }))).toEqual([
      { code: "total_not_positive", amount: 0 },
    ]);
    expect(problems(input({ lines: [line("food_discount", 1200, "baht"), service10] }))).toEqual([
      { code: "total_not_positive", amount: -200 },
    ]);
    expect(problems(input({ items: [] }))).toEqual([{ code: "total_not_positive", amount: 0 }]);
    expect(problems(input({ typedTotal: 0 }))).toEqual([{ code: "total_not_positive", amount: 0 }]);
    expect(problems(input({ typedTotal: -5 }))).toEqual([{ code: "total_not_positive", amount: -5 }]);
  });

  it("food discounts over the Items total, even when a fee or a typed total would hide it", () => {
    const discount = line("food_discount", 1200, "baht");
    const expected = [{ code: "food_discount_over_items", amount: 200 }];
    expect(problems(input({ lines: [discount, line("fee", 300, "baht")] }))).toEqual(expected);
    expect(problems(input({ lines: [discount], typedTotal: 50 }))).toEqual(expected);
  });

  it("a discount split equally that is more than one person had", () => {
    // 60 over two = 30 each; B had 10
    const lines = [line("food_discount", 60, "baht", "equally")];
    const two = { items: [item(100, "A"), item(10, "B")], participants: [{ key: "A" }, { key: "B" }] };
    expect(problems(input({ ...two, lines }))).toEqual([
      { code: "negative_share", participantKey: "B", amount: -20 },
    ]);
    // rounding to whole baht does not hide it
    expect(problems(input({ ...two, lines, wholeBaht: true }))).toEqual([
      { code: "negative_share", participantKey: "B", amount: -20 },
    ]);
  });

  it("more than 10 lines", () => {
    expect(problems(input({ lines: Array.from({ length: 11 }, () => fee40) }))).toEqual([{ code: "too_many_lines" }]);
  });

  it("a name over 40 characters; 40 are fine", () => {
    expect(problems(input({ lines: [fee40, { ...fee40, name: "ก".repeat(41) }] }))).toEqual([
      { code: "line_name_too_long", lineIndex: 1 },
    ]);
    expect(calculate(input({ lines: [{ ...fee40, name: "ก".repeat(40) }] })).billTotal).toBe(1040);
  });

  it("a percent outside 0 to 100 or with more than two decimals", () => {
    for (const value of [101, "100.01", -1, "7.005", 7.005, "", ".", "abc", Number.NaN]) {
      expect(problems(input({ lines: [line("vat", value, "percent")] })), String(value)).toEqual([
        { code: "line_percent", lineIndex: 0 },
      ]);
    }
    expect(calculate(input({ lines: [line("vat", 100, "percent")] })).billTotal).toBe(2000);
  });

  it("an amount in baht that is not money", () => {
    for (const value of [-1, "1.005", "", "1e3", 1_000_000, Number.POSITIVE_INFINITY]) {
      expect(problems(input({ lines: [line("fee", value, "baht")] })), String(value)).toEqual([
        { code: "line_baht", lineIndex: 0 },
      ]);
    }
  });

  it("a percent on a fee or a fee discount; every bad line is named", () => {
    const lines = [line("fee", 10, "percent"), line("fee_discount", 10, "percent")];
    expect(problems(input({ lines }))).toEqual([0, 1].map((lineIndex) => ({ code: "line_unit", lineIndex })));
  });

  // A receipt's service charge need not be a clean 10% of what the bill lists (27 December).
  it("but takes a service charge and VAT in baht, as a receipt prints them", () => {
    const lines = [line("service_charge", "339.68", "baht"), line("vat", "253.38", "baht")];
    const result = calculate(input({ lines, items: [{ price: 3405, assignedTo: [] }], typedTotal: 3998 }));
    expect(result.lines?.map((l) => [l.kind, l.amount])).toEqual([["service_charge", 339.68], ["vat", 253.38], ["adjustment", -0.06]]);
    expect(result.billTotal).toBe(3998);
  });

  it("a kind, unit or Split rule that does not exist, as a request body could hold", () => {
    const odd = (over: object) => problems(input({ lines: [{ ...fee40, ...over } as ChargeLineInput] }));
    expect(odd({ kind: "adjustment" })).toEqual([{ code: "line_kind", lineIndex: 0 }]);
    expect(odd({ kind: "toString" })).toEqual([{ code: "line_kind", lineIndex: 0 }]);
    expect(odd({ unit: "usd" })).toEqual([{ code: "line_unit", lineIndex: 0 }]);
    expect(odd({ rule: "owner" })).toEqual([{ code: "line_rule", lineIndex: 0 }]);
    expect(problems(input({ typedTotal: 1003, adjustmentRule: "owner" as SplitRule }))).toEqual([
      { code: "adjustment_rule" },
    ]);
  });

  it("an item price or a typed total that is not money, and amounts over the app's limit", () => {
    expect(problems(input({ items: [item(1), item(-5)] }))).toEqual([{ code: "item_price", itemIndex: 1 }]);
    expect(problems(input({ typedTotal: 10.005 }))).toEqual([{ code: "typed_total" }]);
    expect(problems(input({ typedTotal: Number.NaN }))).toEqual([{ code: "typed_total" }]);
    expect(problems(input({ typedTotal: 1_000_000 }))).toEqual([{ code: "amount_too_large" }]);
    expect(problems(input({ items: [item(999_999.99, "A")], lines: [fee40] }))).toEqual([{ code: "amount_too_large" }]);
  });

  it("nobody on the bill, the same person twice, or an Owner who is needed and missing", () => {
    expect(problems(input({ participants: [] }))).toEqual([{ code: "no_participants" }]);
    expect(problems(input({ participants: [{ key: "A" }, { key: "A" }] }))).toEqual([
      { code: "duplicate_participant", participantKey: "A" },
    ]);
    expect(problems(input({ ownerKey: "X" }))).toEqual([{ code: "owner_not_on_bill" }]);
    expect(problems(input({ splitType: "equal", ownerKey: "X", wholeBaht: true }))).toEqual([
      { code: "owner_not_on_bill" },
    ]);
    expect(calculate(input({ splitType: "equal", ownerKey: "X" })).billTotal).toBe(1000);
  });
});

describe("the reference cases of spec #15 (four people, items 545.00, Bill total 599.50)", () => {
  const four = ["ploy", "nok", "mint", "beam"];
  // 160 (nok) + 220 (everyone) + 105 (ploy and beam) + 60
  const items = (sixtyFor: string[]) => [
    item(160, "nok"),
    item(220, ...four),
    item(105, "ploy", "beam"),
    item(60, ...sixtyFor),
  ];
  const spec15 = (over: Partial<ChargesInput>) =>
    shares(
      calculate(
        input({ items: items(["mint"]), typedTotal: 599.5, participants: four.map((key) => ({ key })), ownerKey: "ploy", ...over }),
      ),
    );

  it("equal: 149.88, 149.88, 149.87, 149.87", () => {
    expect(spec15({ splitType: "equal" })).toEqual([149.88, 149.88, 149.87, 149.87]);
    expect(spec15({ splitType: "equal", items: [item(599.5)], typedTotal: null })).toEqual([149.88, 149.88, 149.87, 149.87]);
  });

  it("percent 40/30/20/10: 239.80, 179.85, 119.90, 59.95, also with the first typed in baht", () => {
    const people = (first: PercentEntry) =>
      [first, pct(30), pct(20), pct(10)].map((percent, index) => ({ key: four[index], percent }));
    for (const first of [pct(40), baht(239.8)]) {
      expect(spec15({ splitType: "percentage", participants: people(first) })).toEqual([239.8, 179.85, 119.9, 59.95]);
    }
  });

  it("by item: 118.25, 236.50, 126.50, 118.25, and 184.25 for the Owner with the 60.00 dish", () => {
    expect(spec15({})).toEqual([118.25, 236.5, 126.5, 118.25]);
    expect(spec15({ items: items([]) })).toEqual([184.25, 236.5, 60.5, 118.25]);
    expect(spec15({ typedTotal: null })).toEqual([107.5, 215, 115, 107.5]);
  });

  it("percent rows whose rounding leaves up to a satang each: the last row takes it, as today", () => {
    const people = [33.31, 33.33, 33.33].map((p, index) => ({ key: four[index], percent: pct(p) }));
    expect(spec15({ splitType: "percentage", items: [item(100)], typedTotal: null, participants: people })).toEqual([33.31, 33.33, 33.36]);
  });
});

describe("random bills (fixed seed)", () => {
  /** mulberry32: the same bills on every run. */
  function seeded(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const splitTypes: SplitType[] = ["equal", "percentage", "personal"];

  function randomBill(random: () => number, withLines: boolean): ChargesInput {
    const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
    const pick = <T,>(values: T[]) => values[int(0, values.length - 1)];
    const splitType = pick(splitTypes);
    const keys = Array.from({ length: int(1, 12) }, (_, i) => `p${i}`);

    // Whole percents of 100, cut at random points, so they always sum to 100.
    const cuts = [0, ...keys.slice(1).map(() => int(0, 10000)), 10000].sort((a, b) => a - b);
    const typed = random() > 0.1;

    const lineFor = (): ChargeLineInput => {
      const kind = pick<ChargeInputKind>(["service_charge", "vat", "fee", "food_discount", "fee_discount"]);
      const percent = kind === "service_charge" || kind === "vat" || (kind === "food_discount" && random() < 0.5);
      const rule = pick<SplitRule | undefined>([undefined, "in_proportion", "equally"]);
      return line(kind, percent ? int(0, kind === "food_discount" ? 1000 : 2500) / 100 : int(0, 9999) / 100, percent ? "percent" : "baht", rule);
    };

    return {
      splitType,
      items: Array.from({ length: int(1, 8) }, () => item(int(0, 200000) / 100, ...keys.filter(() => random() < 0.4))),
      lines: withLines ? Array.from({ length: int(0, 10) }, lineFor) : [],
      typedTotal: withLines && random() < 0.3 ? int(1, 1000000) / 100 : null,
      participants: keys.map((key, i) => ({
        key,
        ...(splitType === "percentage" && typed ? { percent: pct((cuts[i + 1] - cuts[i]) / 100) } : {}),
      })),
      ownerKey: pick(keys),
      wholeBaht: withLines && random() < 0.5,
    };
  }

  it("keeps every sum, no Share below zero, whole baht for all but the Owner, spare satang to the first of equals", () => {
    const random = seeded(87);
    const seen: Record<string, number> = {};
    for (let n = 0; n < 3000; n++) {
      const bill = randomBill(random, true);
      const result = calculateCharges(bill);
      const outcome = result.ok ? `${bill.splitType}${bill.wholeBaht ? "+baht" : ""}` : result.problems[0]?.code;
      seen[outcome] = (seen[outcome] ?? 0) + 1;
      if (!result.ok) {
        // Only what a random bill can really run into; each carries the amount that is wrong.
        for (const problem of result.problems) {
          expect(["total_not_positive", "food_discount_over_items", "negative_share", "rounding_negative_owner"]).toContain(problem.code);
          if (problem.code === "negative_share") expect(bill.splitType).toBe("personal");
          if (problem.code === "negative_share" || problem.code === "rounding_negative_owner") {
            expect(problem.amount).toBeLessThan(0);
          }
        }
        continue;
      }

      expectSums(result);
      const { participants } = result;
      expect(participants.map((p) => p.key)).toEqual(bill.participants.map((p) => p.key));
      for (const p of participants) {
        expect(p.share).toBeGreaterThanOrEqual(0);
        if (bill.wholeBaht && p.key !== bill.ownerKey) expect(satang(p.share) % 100).toBe(0);
      }
      // Without lines the Shares are today's, compared in the test below.
      if (bill.lines.length > 0) result.lines.forEach((l, index) => {
        for (let i = 1; i < participants.length; i++) {
          const equals =
            bill.splitType === "equal" ||
            (bill.splitType === "percentage"
              ? bill.participants[i].percent?.percent === bill.participants[i - 1].percent?.percent
              : l.rule === "equally");
          if (!equals) continue;
          const before = Math.abs(satang(participants[i - 1].lines[index]));
          const spare = before - Math.abs(satang(participants[i].lines[index]));
          expect([0, 1]).toContain(spare);
        }
      });
    }
    for (const outcome of ["equal", "percentage", "personal", "equal+baht", "percentage+baht", "personal+baht"]) {
      expect(seen[outcome], outcome).toBeGreaterThan(200);
    }
  });

  it("by item with the default rules and no typed total, nobody is refused for a Share below zero", () => {
    const random = seeded(7);
    let done = 0;
    for (let n = 0; n < 4000; n++) {
      const bill = randomBill(random, true);
      const small = random() < 0.5;
      const result = calculateCharges({
        ...bill,
        splitType: "personal",
        typedTotal: null,
        wholeBaht: false,
        // Lines of a few satang make rounding matter most.
        items: bill.items.map((row) => (small ? { ...row, price: Math.floor(random() * 6) / 100 } : row)),
        lines: bill.lines.map(({ kind, name, value, unit }) => ({
          kind,
          name,
          unit,
          value: small && unit === "baht" ? Math.floor(random() * 9) / 100 : value,
        })),
      });
      if (result.ok) {
        expectSums(result);
        done += 1;
      } else expect(result.problems.map((p) => p.code)).not.toContain("negative_share");
    }
    expect(done).toBeGreaterThan(2000);
  });

  it("people typed in baht keep exactly those amounts as their Shares, whatever the lines", () => {
    const random = seeded(41);
    let checked = 0;
    for (let n = 0; n < 1000; n++) {
      const bill = { ...randomBill(random, true), splitType: "equal" as const, wholeBaht: false };
      // Half of them hold items of a few satang beside the lines, where rounding is largest.
      if (random() < 0.5) bill.items = bill.items.map((row) => ({ ...row, price: Math.floor(random() * 6) / 100 }));
      const equal = calculateCharges(bill);
      if (!equal.ok) continue;
      // The Bill total cut at random points: amounts above zero that sum to it.
      const total = satang(equal.billTotal);
      const count = bill.participants.length;
      if (total < count) continue;
      const amounts = bill.participants.map(() => 1 + Math.floor(random() ** 6 * Math.floor(total / count - 1)));
      amounts[count - 1] = total - amounts.slice(0, -1).reduce((s, a) => s + a, 0);
      const participants = bill.participants.map((p, i) => ({ key: p.key, percent: baht(amounts[i] / 100) }));
      const result = calculate({ ...bill, splitType: "percentage", participants });
      expect(result.participants.map((p) => satang(p.share))).toEqual(amounts);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(500);
  });

  it("with no lines, typed total or not, the Shares are the create form's of today", () => {
    const random = seeded(15);
    const compared: Record<string, number> = {};
    for (let n = 0; n < 1000; n++) {
      const bill = randomBill(random, false);
      if (random() < 0.7) bill.typedTotal = Math.ceil(random() * 1000000) / 100;
      const today = computeBill({
        splitType: bill.splitType,
        title: "",
        description: "",
        items: bill.items.map((row, i) => ({ id: `i${i}`, name: "x", qty: "1", price: String(row.price), assignedTo: row.assignedTo })),
        participants: bill.participants.map((p) => ({ localId: p.key, kind: "guest", name: p.key })),
        typedTotal: bill.typedTotal,
        percent: Object.fromEntries(bill.participants.flatMap((p) => (p.percent ? [[p.key, p.percent]] : []))),
        ownerKey: bill.ownerKey,
      });
      if (today.total.total <= 0 || today.percentGap !== 0) continue;
      expect(shares(calculate(bill))).toEqual(today.rows.map((r) => r.amount));
      const group = `${bill.splitType}${bill.typedTotal === null ? "" : "+typed"}`;
      compared[group] = (compared[group] ?? 0) + 1;
    }
    for (const type of splitTypes) {
      expect(compared[type], type).toBeGreaterThan(50);
      expect(compared[`${type}+typed`], `${type}+typed`).toBeGreaterThan(150);
    }
  });
});
