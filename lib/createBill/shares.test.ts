import { describe, expect, it } from "vitest";
import { computeBill } from "./shares";
import { bill, four, item, mint, mockItems, nok, ploy } from "./testData";
import type { PercentEntry } from "./types";

const amounts = (input: Parameters<typeof computeBill>[0]) => computeBill(input).rows.map((r) => r.amount);

const pct = (percent: number): PercentEntry => ({ mode: "percent", percent, amount: "" });
const baht = (amount: number): PercentEntry => ({ mode: "amount", percent: "", amount });

describe("equal split (reference: 599.50 over four)", () => {
  it("gives 149.88, 149.88, 149.87, 149.87", () => {
    expect(amounts(bill({ splitType: "equal" }))).toEqual([149.88, 149.88, 149.87, 149.87]);
  });

  it("splits a typed total, not the items sum", () => {
    expect(amounts(bill({ typedTotal: 600 }))).toEqual([150, 150, 150, 150]);
  });

  it("leaves out a row that is not a person yet (no account chosen)", () => {
    const blank = { localId: "l-x", kind: "user" as const, name: "" };
    expect(amounts(bill({ participants: [ploy, nok, blank], typedTotal: 100 }))).toEqual([50, 50]);
  });
});

describe("percent split (reference: 40/30/20/10 of 599.50)", () => {
  const forty = {
    "l-ploy": pct(40),
    "l-nok": pct(30),
    "l-mint": pct(20),
    "l-beam": pct(10),
  };

  it("gives 239.80, 179.85, 119.90, 59.95", () => {
    const input = bill({ splitType: "percentage", percent: forty });
    expect(amounts(input)).toEqual([239.8, 179.85, 119.9, 59.95]);
    expect(computeBill(input).rows.map((r) => r.percent)).toEqual([40, 30, 20, 10]);
  });

  it("a row typed in baht keeps its amount and the others follow their percent", () => {
    const input = bill({
      splitType: "percentage",
      percent: { ...forty, "l-ploy": baht(239.8) },
    });
    expect(amounts(input)).toEqual([239.8, 179.85, 119.9, 59.95]);
  });

  it("with no percent typed by anybody, it is the equal split", () => {
    const input = bill({ splitType: "percentage", participants: [ploy, nok, mint], typedTotal: 100 });
    expect(amounts(input)).toEqual([33.34, 33.33, 33.33]);
    expect(amounts(bill({ splitType: "percentage", percent: { "l-ploy": pct(0) } }))).toEqual([
      149.88, 149.88, 149.87, 149.87,
    ]);
  });

  it("a gap of one satang per percent row is put on the last percent row", () => {
    // 3 rows of 33.31/33.33/33.33 of 100.00 miss the total by 3 satang
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok, mint],
      typedTotal: 100,
      percent: { "l-ploy": pct(33.31), "l-nok": pct(33.33), "l-mint": pct(33.33) },
    });
    const result = computeBill(input);
    expect(result.rows.map((r) => r.amount)).toEqual([33.31, 33.33, 33.36]);
    expect(result.percentGap).toBe(0);
  });

  it("a gap of more than one satang per percent row is left, with its amount", () => {
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok, mint],
      typedTotal: 100,
      percent: { "l-ploy": pct(33.3), "l-nok": pct(33.33), "l-mint": pct(33.33) },
    });
    const result = computeBill(input);
    // 33.30 + 33.33 + 33.33 = 99.96: 4 satang short with 3 percent rows
    expect(result.rows.map((r) => r.amount)).toEqual([33.3, 33.33, 33.33]);
    expect(result.percentGap).toBe(0.04);
  });

  it("amount rows allow no gap at all (no percent row to absorb it)", () => {
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok],
      typedTotal: 100,
      percent: { "l-ploy": baht(50), "l-nok": baht(49.99) },
    });
    expect(computeBill(input).percentGap).toBe(0.01);
  });

  it("over the total gives a negative gap", () => {
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok],
      typedTotal: 100,
      percent: { "l-ploy": pct(60), "l-nok": pct(50) },
    });
    expect(computeBill(input).percentGap).toBe(-10);
  });

  it("a row left empty while others typed is reported missing", () => {
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok],
      typedTotal: 100,
      percent: { "l-ploy": pct(50) },
    });
    const result = computeBill(input);
    expect(result.percentMissing).toBe(true);
    expect(result.rows.map((r) => r.amount)).toEqual([50, 0]);
  });

  it("never takes a satang off a row that has none to give", () => {
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok, mint],
      typedTotal: 0.02,
      percent: { "l-ploy": pct(50), "l-nok": pct(50), "l-mint": pct(0) },
    });
    for (const amount of amounts(input)) expect(amount).toBeGreaterThanOrEqual(0);
  });

  it("clamps a percent over 100 and keeps two decimals of one typed with more", () => {
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok],
      typedTotal: 200,
      percent: { "l-ploy": pct(150), "l-nok": pct(0) },
    });
    expect(amounts(input)).toEqual([200, 0]);
    const half = bill({
      splitType: "percentage",
      participants: [ploy, nok],
      typedTotal: 200,
      percent: { "l-ploy": pct(12.5), "l-nok": pct(87.5) },
    });
    expect(amounts(half)).toEqual([25, 175]);
  });
});

describe("by item (reference: subtotal 545.00, total 599.50)", () => {
  it("gives 118.25 / 236.50 / 126.50 / 118.25", () => {
    const input = bill({ splitType: "personal", items: mockItems(["l-mint"]), typedTotal: 599.5 });
    expect(amounts(input)).toEqual([118.25, 236.5, 126.5, 118.25]);
  });

  it("puts the 60.00 dish nobody had on the owner: 184.25 / 236.50 / 60.50 / 118.25", () => {
    const input = bill({ splitType: "personal", items: mockItems([]), typedTotal: 599.5 });
    const result = computeBill(input);
    expect(result.rows.map((r) => r.amount)).toEqual([184.25, 236.5, 60.5, 118.25]);
    expect(result.unassigned).toEqual({ count: 1, amount: 60 });
  });

  it("without a typed total the shares add up to the items", () => {
    const input = bill({ splitType: "personal", items: mockItems(["l-mint"]) });
    expect(amounts(input)).toEqual([107.5, 215, 115, 107.5]);
  });

  it("an item assigned to a person removed since counts as unassigned", () => {
    const input = bill({
      splitType: "personal",
      participants: [ploy, nok],
      items: [item("i1", "a", "1", "100", ["l-gone"]), item("i2", "b", "1", "50", ["l-nok"])],
    });
    const result = computeBill(input);
    expect(result.unassigned).toEqual({ count: 1, amount: 100 });
    expect(result.rows.map((r) => r.amount)).toEqual([100, 50]);
  });

  it("an unnamed row is not an item", () => {
    const input = bill({
      splitType: "personal",
      participants: [ploy, nok],
      items: [item("i1", "a", "1", "100", ["l-nok"]), item("i2", "", "1", "999", [])],
    });
    expect(computeBill(input).unassigned.count).toBe(0);
  });

  it("the shares always add up to the total, odd satang included", () => {
    const input = bill({
      splitType: "personal",
      participants: [ploy, nok, mint],
      items: [item("i1", "a", "1", "100", ["l-ploy", "l-nok", "l-mint"]), item("i2", "b", "1", "33.33", ["l-nok"])],
      typedTotal: 150.01,
    });
    const sum = amounts(input).reduce((s, a) => s + Math.round(a * 100), 0);
    expect(sum).toBe(15001);
  });
});

describe("a split with nobody on it", () => {
  it("has no rows", () => {
    expect(computeBill(bill({ participants: [] })).rows).toEqual([]);
    expect(computeBill(bill({ splitType: "personal", participants: [] })).rows).toEqual([]);
    expect(computeBill(bill({ splitType: "percentage", participants: [] })).rows).toEqual([]);
  });
});

describe("participants", () => {
  it("only rows that are a person take a share", () => {
    expect(computeBill(bill({ participants: four })).rows).toHaveLength(4);
  });
});

describe("percent rows: stale fields and tiny gaps", () => {
  it("a stale amount on a row back in percent mode does not count as typed", () => {
    const stale: PercentEntry = { mode: "percent", percent: "", amount: 50 };
    const out = computeBill(bill({ typedTotal: 100, splitType: "percentage", participants: [ploy, nok], percent: { "l-ploy": stale, "l-nok": stale } }));
    expect(out.rows.map((r) => r.amount)).toEqual([50, 50]);
    expect(out.percentMissing).toBe(false);
  });

  it("a one-satang gap with a 0% row beside amount rows lands on that row", () => {
    const out = computeBill(bill({ typedTotal: 100.01, splitType: "percentage", participants: [ploy, nok, mint], percent: { "l-ploy": baht(50), "l-nok": baht(50), "l-mint": pct(0) } }));
    expect(out.rows.map((r) => r.amount)).toEqual([50, 50, 0.01]);
    expect(out.percentGap).toBe(0);
  });

  it("a one-satang overshoot with only 0% rows to take it is reported, not hidden", () => {
    const out = computeBill(bill({ typedTotal: 99.99, splitType: "percentage", participants: [ploy, nok, mint], percent: { "l-ploy": baht(50), "l-nok": baht(50), "l-mint": pct(0) } }));
    expect(out.percentGap).toBe(-0.01);
  });
});
