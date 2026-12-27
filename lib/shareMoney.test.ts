import { describe, expect, it } from "vitest";
import { editedShareText, paidSoFarParts, shareMoney } from "./shareMoney";

// Issue #39. Amounts are the ones of spec #13: 100 counted, a share of 150 or 70.

/** A row and what every screen says about it: [paid, due, overpaid], history's line in its parts. */
const ROWS: Array<[string, Parameters<typeof shareMoney>[0], [number, number, number], string[]]> = [
  ["100 counted of 150", { amount: 150, paidAmount: 100, paymentStatus: "unpaid" }, [100, 50, 0], ["จ่ายแล้ว 100.00", "ค้างอีก 50.00"]],
  ["100 counted of 70", { amount: 70, paidAmount: 100, paymentStatus: "paid" }, [100, 0, 30], ["จ่ายเกิน 30.00", "ต้องคืน"]],
  ["100 counted of 0", { amount: 0, paidAmount: 100, paymentStatus: "paid" }, [100, 0, 100], ["จ่ายเกิน 100.00", "ต้องคืน"]],
  ["one satang short", { amount: 33.34, paidAmount: 33.33, paymentStatus: "unpaid" }, [33.33, 0.01, 0], ["จ่ายแล้ว 33.33", "ค้างอีก 0.01"]],
  ["one satang over", { amount: 0.3, paidAmount: 0.31, paymentStatus: "paid" }, [0.31, 0, 0.01], ["จ่ายเกิน 0.01", "ต้องคืน"]],
  ["thousands", { amount: 2500, paidAmount: 1000, paymentStatus: "unpaid" }, [1000, 1500, 0], ["จ่ายแล้ว 1,000.00", "ค้างอีก 1,500.00"]],
  // Bills never changed: no line, so the screens stay as they were.
  ["paid in full", { amount: 100, paidAmount: 100, paymentStatus: "paid" }, [100, 0, 0], []],
  ["an old paid row, no paidAmount", { amount: 100, paymentStatus: "paid" }, [100, 0, 0], []],
  ["an old 'pending' row", { amount: 100, paymentStatus: "pending" }, [100, 0, 0], []],
  ["unpaid, 0 counted", { amount: 100, paidAmount: 0, paymentStatus: "unpaid" }, [0, 100, 0], []],
  ["an old unpaid row", { amount: 100, paymentStatus: "unpaid" }, [0, 100, 0], []],
  ["a share of 0", { amount: 0, paymentStatus: "paid" }, [0, 0, 0], []],
];

describe("what a row shows as paid, due and overpaid", () => {
  it.each(ROWS)("%s", (_name, row, [paidAmount, due, overpaid], line) => {
    const money = shareMoney(row);
    expect(money).toMatchObject({ paidAmount, due, overpaid });
    expect(paidSoFarParts(money)).toEqual(line);
  });

  it("says nothing on the owner's own row, whatever is stored on it", () => {
    const money = shareMoney({ amount: 150, paidAmount: 100, paymentStatus: "unpaid" }, true);
    expect(money).toMatchObject({ due: 0, overpaid: 0 });
    expect(paidSoFarParts(money)).toEqual([]);
  });
});

describe("the edit sheet's line while the owner types, 100 counted", () => {
  const typed = (amount: number | "") => editedShareText(shareMoney({ amount, paidAmount: 100 }));

  it.each<[number | "", string]>([
    ["", "จ่ายเกินจะต้องคืน 100.00"],
    [1, "จ่ายเกินจะต้องคืน 99.00"],
    [15, "จ่ายเกินจะต้องคืน 85.00"],
    [150, "ค้างจ่ายเพิ่ม 50.00"],
    [100, ""],
    [100.01, "ค้างจ่ายเพิ่ม 0.01"],
    [70, "จ่ายเกินจะต้องคืน 30.00"],
  ])("%s", (amount, text) => expect(typed(amount)).toBe(text));

  it("says nothing for a person with nothing counted", () => {
    expect(editedShareText(shareMoney({ amount: 150, paidAmount: 0 }))).toBe("");
  });
});
