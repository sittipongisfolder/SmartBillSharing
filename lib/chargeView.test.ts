import { describe, expect, it } from "vitest";
import { chargeRows, hasCharges } from "@/lib/chargeView";

// #93: the Charge lines of a stored bill as a receipt lists them. Amounts are
// the reference case of spec #86; what is stored for a discount is positive.
const discount = { kind: "food_discount", name: "ส่วนลด", value: 100, unit: "baht", amount: 100 } as const;
const service = { kind: "service_charge", name: "ค่าบริการ", value: 10, unit: "percent", amount: 90 } as const;
const vat = { kind: "vat", name: "VAT", value: 7.5, unit: "percent", amount: 69.3 } as const;
const fee = { kind: "fee", name: "ค่าส่ง", value: 40, unit: "baht", amount: 40 } as const;

describe("chargeRows", () => {
  it("lists every line in the stored order: a percent beside its name, a discount taken off", () => {
    expect(chargeRows([discount, service, vat, fee])).toEqual([
      { label: "ส่วนลด", amount: -100 },
      { label: "ค่าบริการ 10%", amount: 90 },
      { label: "VAT 7.5%", amount: 69.3 },
      { label: "ค่าส่ง", amount: 40 },
    ]);
  });

  it("a discount on the fees is taken off too, by what it came to and not by what was typed", () => {
    expect(chargeRows([{ ...discount, kind: "fee_discount", name: "ส่วนลดค่าส่ง", value: 60, amount: 40 }])).toEqual([
      { label: "ส่วนลดค่าส่ง", amount: -40 },
    ]);
  });

  it("an adjustment keeps the sign it is stored with", () => {
    const adjustment = { kind: "adjustment", name: "ปรับยอด", unit: "baht" } as const;
    expect(chargeRows([{ ...adjustment, value: 0.7, amount: 0.7 }, { ...adjustment, value: -0.3, amount: -0.3 }]).map((r) => r.amount)).toEqual([0.7, -0.3]);
  });

  it("a discount that came to nothing is 0.00, not -0.00", () => {
    expect(Object.is(chargeRows([{ ...discount, value: 0, amount: 0 }])[0].amount, 0)).toBe(true);
  });

  it("a bill without lines has none", () => {
    expect([chargeRows(undefined), chargeRows([])]).toEqual([[], []]);
  });
});

describe("hasCharges", () => {
  it.each([
    ["lines", { chargeLines: [fee] }, true],
    ["whole baht only", { wholeBaht: true }, true],
    ["neither", {}, false],
    ["an empty list and the option off", { chargeLines: [], wholeBaht: false }, false],
  ])("%s", (_name, bill, expected) => {
    expect(hasCharges(bill)).toBe(expected);
  });
});
