import { describe, expect, it } from "vitest";
import { settleBillMoney } from "@/lib/billCharges";
import { calculateCharges, type ChargeInputKind, type ChargesInput, type ChargesResult } from "@/lib/charges";
import type { SplitType } from "@/lib/createBill/types";

/** What the form sends for a result of the calculation, settled as an opened bill. */
function settle(input: ChargesInput, result: Extract<ChargesResult, { ok: true }>) {
  return settleBillMoney({
    body: {
      totalPrice: result.billTotal,
      wholeBaht: input.wholeBaht,
      chargeLines: result.lines.map(({ kind, name, value, unit, rule, amount }) => ({ kind, name, value, unit, rule, amount })),
    },
    splitType: input.splitType,
    items: input.items,
    participants: result.participants.map(({ key, share, ...parts }) => ({ userId: key, amount: share, sentParts: parts })),
    ownerId: input.ownerKey,
    draft: false,
  });
}

/** Repeatable random numbers (mulberry32). */
function random(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

describe("settleBillMoney takes what the calculation gives", () => {
  it("a typed total on a percent bill without lines, whose rounding leaves the last person -0.01 of +0.01", () => {
    // 27, 40 and 33 percent: 0.02 is 0.01, 0.01, 0.00 and the item of 0.01 is 0.00, 0.00, 0.01.
    const percents = [27, 40, 33];
    const input: ChargesInput = {
      splitType: "percentage",
      items: [{ price: 0.01, assignedTo: [] }],
      lines: [],
      typedTotal: 0.02,
      participants: percents.map((percent, i) => ({ key: `p${i}`, percent: { mode: "percent", percent, amount: "" } })),
      ownerKey: "p0",
      wholeBaht: false,
    };
    const result = calculateCharges(input);
    if (!result.ok) throw new Error("expected a result");
    expect(result.participants.map((p) => p.lines)).toEqual([[0.01], [0.01], [-0.01]]);
    expect(settle(input, result).ok).toBe(true);
  });

  it("20,000 random bills (seed 88): none is refused, Shares and parts are kept", () => {
    const r = random(88);
    const kinds: ChargeInputKind[] = ["service_charge", "vat", "fee", "food_discount", "fee_discount"];
    let settled = 0;
    let mixed = 0;
    for (let i = 0; i < 20_000; i += 1) {
      const top = r(2) ? 30 : 30_000;
      const keys = Array.from({ length: 1 + r(5) }, (_, k) => `p${k}`);
      const items = Array.from({ length: 1 + r(4) }, () => ({ price: r(top) / 100, assignedTo: keys.filter(() => r(2) === 1) }));
      const total = items.reduce((s, item) => s + Math.round(item.price * 100), 0);
      const lines = Array.from({ length: r(2) * (1 + r(4)) }, () => {
        const kind = kinds[r(5)];
        const percent = kind === "service_charge" || kind === "vat";
        return {
          kind,
          name: kind,
          value: percent ? r(3000) / 100 : r(top) / 100,
          unit: percent ? ("percent" as const) : ("baht" as const),
          rule: r(2) ? ("equally" as const) : ("in_proportion" as const),
        };
      });
      const cuts = keys.map(() => r(100) + 1);
      const cutSum = cuts.reduce((s, c) => s + c, 0);
      let left = 100;
      const input: ChargesInput = {
        splitType: (["personal", "percentage", "equal"] as SplitType[])[r(3)],
        items,
        lines,
        typedTotal: r(3) ? Math.max(1, total + r(r(2) ? 6 : 200) - 3) / 100 : null,
        ...(r(3) ? {} : { adjustmentRule: "equally" as const }),
        participants: keys.map((key, k) => {
          const percent = k === keys.length - 1 ? left : Math.floor((cuts[k] * 100) / cutSum);
          left -= percent;
          return { key, percent: { mode: "percent" as const, percent, amount: "" as const } };
        }),
        ownerKey: "p0",
        wholeBaht: r(2) === 1,
      };
      const result = calculateCharges(input);
      if (!result.ok || (result.lines.length === 0 && !input.wholeBaht)) continue;
      const money = settle(input, result);
      if (!money.ok) throw new Error(`${money.message} ${JSON.stringify({ input, result })}`);
      expect(money.participants.map(({ amount, parts }) => ({ amount, ...parts }))).toEqual(
        result.participants.map(({ items: own, lines: parts, rounding, share }) => ({
          amount: share, items: own, lines: parts, ...(rounding === undefined ? {} : { rounding }),
        })),
      );
      settled += 1;
      if (result.participants.some((p) => p.lines.some((part, k) => part * result.lines[k].signedAmount < 0))) mixed += 1;
    }
    expect(settled).toBeGreaterThan(10_000);
    // The case of the test above is among them, or this proves less than it says.
    expect(mixed).toBeGreaterThan(0);
  });
});
