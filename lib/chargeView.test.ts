import { describe, expect, it } from "vitest";
import { chargeRows, hasCharges, receiptLines, rowsBeforeTotal, shareRows } from "@/lib/chargeView";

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

// #92: why a person owes what they owe. Ann's Share in the reference case.
describe("shareRows", () => {
  const chargeLines = [discount, { ...service }, { ...vat, value: 7 }, fee];
  const ann = { amount: 331.12, parts: { items: 300, lines: [-30, 27, 20.79, 13.33] } };

  it("lists the items, then every line with the person's own amount", () => {
    expect(shareRows(chargeLines, ann)).toEqual([
      { label: "รายการ", amount: 300 },
      { label: "ส่วนลด", amount: -30 },
      { label: "ค่าบริการ 10%", amount: 27 },
      { label: "VAT 7%", amount: 20.79 },
      { label: "ค่าส่ง", amount: 13.33 },
    ]);
  });

  it.each([
    ["down", 331, -0.12],
    ["up", 332, 0.88],
  ])("a Share rounded %s ends with the rounding", (_way, amount, rounding) => {
    const rows = shareRows(chargeLines, { amount, parts: { ...ann.parts, rounding } });
    expect([rows.length, rows.at(-1)]).toEqual([6, { label: "ปัดเศษ", amount: rounding }]);
  });

  it("a rounding of 0 is not listed", () => {
    expect(shareRows(chargeLines, { ...ann, parts: { ...ann.parts, rounding: 0 } })).toHaveLength(5);
  });

  it("whole baht without a line: the items and the rounding", () => {
    expect(shareRows(undefined, { amount: 33, parts: { items: 33.33, lines: [], rounding: -0.33 } })).toEqual([
      { label: "รายการ", amount: 33.33 },
      { label: "ปัดเศษ", amount: -0.33 },
    ]);
  });

  it.each<[string, Parameters<typeof shareRows>]>([
    ["a bill from before the lines", [undefined, { amount: 331.12 }]],
    ["lines, but no parts for this person", [chargeLines, { amount: 331.12 }]],
    ["parts of null", [chargeLines, { amount: 331.12, parts: null }]],
    ["a part missing for a line", [chargeLines, { amount: 331.12, parts: { items: 317.79, lines: [-30, 27, 20.79 - 4.46] } }]],
    ["a part for no line", [[discount], { amount: 280, parts: { items: 300, lines: [-30, 10] } }]],
    ["parts a satang off the Share", [chargeLines, { ...ann, amount: 331.13 }]],
    ["parts without their list of lines", [undefined, { amount: 300, parts: { items: 300 } }]],
    ["a part that is not money", [chargeLines, { amount: 331.12, parts: { items: 300, lines: [-30, 27, 20.79, NaN] } }]],
    ["no Share, as after a slip whose bill could not be read", [chargeLines, {}]],
  ])("shows the Share alone for %s", (_name, args) => {
    expect(shareRows(...args)).toEqual([]);
  });
});

describe("receiptLines", () => {
  const items = [{ price: 500 }, { price: 300 }, { price: 200 }];
  const chargeLines = [discount, service, { ...vat, value: 7 }, fee];

  it("gives the Items total and the lines, which sum to the Bill total", () => {
    expect(receiptLines({ items, chargeLines, totalPrice: 1099.3 })).toEqual({ itemsTotal: 1000, lines: chargeLines });
  });

  it.each([
    [0.7, 1100],
    [-0.3, 1099],
  ])("a typed total: the adjustment of %s is one of them", (amount, totalPrice) => {
    const lines = [...chargeLines, { kind: "adjustment", name: "ปรับยอด", value: amount, unit: "baht", amount } as const];
    expect(receiptLines({ items, chargeLines: lines, totalPrice })?.lines).toHaveLength(5);
  });

  it.each([
    ["no field, as on a bill from before", { items, totalPrice: 1099.3 }],
    ["an empty list, as with whole baht only", { items, chargeLines: [], totalPrice: 1000 }],
    ["lines that do not sum to the total, as on a half-done draft", { items, chargeLines: [{ ...discount, amount: 1500 }], totalPrice: 0 }],
    ["no items stored", { chargeLines, totalPrice: 1099.3 }],
  ])("nothing to list: %s", (_name, bill) => {
    expect(receiptLines(bill)).toBeNull();
  });
});

describe("rowsBeforeTotal", () => {
  const prices = (...all: number[]) => all.map((price) => ({ price }));

  // Written against the expression the history page had before #92.
  it.each([
    ["more than the items", prices(300), 330, [{ label: "ค่าบริการ / ภาษี", amount: 30 }]],
    ["less than the items", prices(500, 300, 200), 900, [{ label: "ส่วนลด", amount: -100 }]],
    ["a satang more", prices(33.33, 33.33, 33.33), 100, [{ label: "ค่าบริการ / ภาษี", amount: 0.01 }]],
    ["a satang less", prices(0.1, 0.2), 0.29, [{ label: "ส่วนลด", amount: -0.01 }]],
    ["the items exactly", prices(0.1, 0.2), 0.3, []],
    ["the items, a hair off as an old row can be", prices(33.3333, 66.6667), 100, []],
    ["more than items stored with too many decimals", prices(33.3333, 33.3333), 70, [{ label: "ค่าบริการ / ภาษี", amount: 3.34 }]],
    ["a total stored with too many decimals", prices(100), 100.004, []],
    ["a total of 0", prices(100), 0, [{ label: "ส่วนลด", amount: -100 }]],
    ["no items", [], 100, []],
    ["no list of items", undefined, 100, []],
  ])("a bill without lines, its total %s: one line for the difference, or none", (_name, items, totalPrice, rows) => {
    expect(rowsBeforeTotal({ items, totalPrice })).toEqual(rows);
    expect(rowsBeforeTotal({ items, totalPrice, chargeLines: [] })).toEqual(rows);
  });

  const items = prices(500, 300, 200);
  const chargeLines = [discount, service, { ...vat, value: 7 }, fee];

  it("a bill with lines: every line in place of the single one", () => {
    expect(rowsBeforeTotal({ items, chargeLines, totalPrice: 1099.3 })).toEqual(chargeRows(chargeLines));
  });

  it("lines that cancel out are still listed", () => {
    const lines = [discount, { ...fee, value: 100, amount: 100 }];
    expect(rowsBeforeTotal({ items, chargeLines: lines, totalPrice: 1000 })).toEqual(chargeRows(lines));
  });

  it("lines that do not sum to the total give way to the single line", () => {
    expect(rowsBeforeTotal({ items, chargeLines, totalPrice: 1100 })).toEqual([{ label: "ค่าบริการ / ภาษี", amount: 100 }]);
  });
});
