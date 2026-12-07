import { describe, expect, it } from "vitest";
import { itemsSum, lineTotal, resolveTotal, typeTotal } from "./total";
import { item } from "./testData";

describe("lineTotal", () => {
  it("is quantity times unit price", () => {
    expect(lineTotal(item("a", "x", "3", "19.90"))).toBe(59.7);
  });

  it("treats an empty or zero quantity as 1", () => {
    expect(lineTotal(item("a", "x", "", "10"))).toBe(10);
    expect(lineTotal(item("a", "x", "0", "10"))).toBe(10);
  });

  it("reads the text of a field being typed as a person types it", () => {
    for (const typed of ["", ".", "0.", "12.", ".5", "1,2"]) {
      const total = lineTotal(item("a", "x", "1", typed));
      expect(Number.isFinite(total)).toBe(true);
    }
    expect(lineTotal(item("a", "x", "1", "12."))).toBe(12);
    expect(lineTotal(item("a", "x", "1", ".5"))).toBe(0.5);
  });

  it("is never more than the most an amount can be", () => {
    expect(lineTotal(item("a", "x", "99", "999999.99"))).toBe(999999.99);
  });
});

describe("itemsSum", () => {
  it("adds the named items exactly (0.1 + 0.2 style sums)", () => {
    expect(itemsSum([item("a", "x", "1", "0.10"), item("b", "y", "1", "0.20")])).toBe(0.3);
  });

  it("leaves out a row with no name, as it is not saved", () => {
    expect(itemsSum([item("a", "x", "1", "10"), item("b", "  ", "1", "99")])).toBe(10);
  });
});

describe("resolveTotal: follow the items until a different total is typed", () => {
  const items = [item("a", "x", "1", "500"), item("b", "y", "1", "45")];

  it("follows the items sum while nothing was typed", () => {
    expect(resolveTotal(items, null)).toEqual({ itemsSum: 545, total: 545, typed: false, difference: 0 });
  });

  it("keeps a typed total and reports its difference from the items", () => {
    expect(resolveTotal(items, 599.5)).toEqual({ itemsSum: 545, total: 599.5, typed: true, difference: 54.5 });
  });

  it("a typed total survives a later item edit and the difference moves", () => {
    const edited = [item("a", "x", "1", "500"), item("b", "y", "1", "100")];
    expect(resolveTotal(edited, 599.5)).toEqual({ itemsSum: 600, total: 599.5, typed: true, difference: -0.5 });
  });

  it("a total under the items sum is a discount: negative difference", () => {
    expect(resolveTotal(items, 500).difference).toBe(-45);
  });

  it("a typed total over the most an amount can be is capped", () => {
    expect(resolveTotal(items, 5_000_000).total).toBe(999999.99);
  });
});

describe("typeTotal: what the total field keeps", () => {
  const items = [item("a", "x", "1", "545")];

  it("keeps a different total", () => {
    expect(typeTotal(599.5, items)).toBe(599.5);
  });

  it("follows again when the typed total is empty or zero", () => {
    expect(typeTotal(0, items)).toBeNull();
    expect(typeTotal(Number.NaN, items)).toBeNull();
  });

  it("resolveTotal: a stored total equal to the items sum follows (not typed, no difference)", () => {
    expect(resolveTotal(items, 545)).toEqual({ itemsSum: 545, total: 545, typed: false, difference: 0 });
    const edited = [item("a", "x", "1", "600")];
    expect(resolveTotal(edited, 545).typed).toBe(true);
  });

  it("follows when the typed total equals the items sum", () => {
    expect(typeTotal(545, items)).toBeNull();
  });

  it("'use the items sum' is typing nothing: the total follows after an item edit", () => {
    const back = typeTotal(0, items);
    const edited = [item("a", "x", "1", "600")];
    expect(resolveTotal(edited, back).total).toBe(600);
  });
});
