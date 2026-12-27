import { describe, expect, it } from "vitest";
import { keepLineTotal } from "@/lib/ocrItems";

describe("keepLineTotal", () => {
  it("keeps '3 for 100' at 100, as one item with the quantity in its name", () => {
    expect(keepLineTotal({ name: "ไก่ย่าง", qty: 3, unit_price: 33.33, line_total: 100 })).toEqual({
      name: "ไก่ย่าง (×3)",
      qty: 1,
      unit_price: 100,
      line_total: 100,
    });
  });

  it("leaves a line that quantity × unit price already gives", () => {
    const line = { name: "น้ำ", qty: 2, unit_price: 15, line_total: 30 };
    expect(keepLineTotal(line)).toBe(line);
  });

  it("leaves a single item and a line without a total", () => {
    const one = { name: "ส้มตำ", qty: 1, unit_price: 60, line_total: 60 };
    const none = { name: "x", qty: 3, unit_price: 0, line_total: 0 };
    expect(keepLineTotal(one)).toBe(one);
    expect(keepLineTotal(none)).toBe(none);
  });
});
