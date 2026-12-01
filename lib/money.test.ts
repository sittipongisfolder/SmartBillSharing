import { describe, expect, it } from "vitest";
import { formatAmount, formatBaht, splitEqually, toSatang } from "@/lib/money";

// Expected shares are worked out by hand in satang, not taken from the code.
const sumSatang = (shares: number[]) => shares.reduce((s, v) => s + Math.round(v * 100), 0);

describe("splitEqually", () => {
  it("splits an even total into equal shares", () => {
    expect(splitEqually(300, 3)).toEqual([100, 100, 100]);
  });

  it("gives the leftover satang to the first people: 100.00 / 3", () => {
    // 10000 satang / 3 = 3333 each, 1 left over
    expect(splitEqually(100, 3)).toEqual([33.34, 33.33, 33.33]);
  });

  it("does not overshoot when the share rounds up: 10.00 / 6", () => {
    // 1000 satang / 6 = 166 each, 4 left over. Rounding 1.666… up to 1.67 for
    // everyone would charge 10.02.
    const shares = splitEqually(10, 6);
    expect(shares).toEqual([1.67, 1.67, 1.67, 1.67, 1.66, 1.66]);
    expect(sumSatang(shares)).toBe(1000);
  });

  it("does not overshoot 200.00 / 3", () => {
    // 20000 / 3 = 6666 each, 2 left over
    const shares = splitEqually(200, 3);
    expect(shares).toEqual([66.67, 66.67, 66.66]);
    expect(sumSatang(shares)).toBe(20000);
  });

  it("handles a total smaller than one satang each: 0.05 / 10", () => {
    const shares = splitEqually(0.05, 10);
    expect(shares).toEqual([0.01, 0.01, 0.01, 0.01, 0.01, 0, 0, 0, 0, 0]);
    expect(sumSatang(shares)).toBe(5);
  });

  it("always sums to the total", () => {
    for (const total of [0.01, 1, 99.99, 1177, 12345.67, 999999.99]) {
      for (const count of [1, 2, 3, 7, 13]) {
        expect(sumSatang(splitEqually(total, count))).toBe(Math.round(total * 100));
      }
    }
  });

  it("returns no shares for nobody, and zeros for no money", () => {
    expect(splitEqually(100, 0)).toEqual([]);
    expect(splitEqually(100, -2)).toEqual([]);
    expect(splitEqually(0, 2)).toEqual([0, 0]);
    expect(splitEqually(-50, 2)).toEqual([0, 0]);
    expect(splitEqually(Number.NaN, 2)).toEqual([0, 0]);
  });
});

describe("toSatang", () => {
  it("rounds to the nearest satang without floating-point drift", () => {
    expect(toSatang(0.1 + 0.2)).toBe(30);
    expect(toSatang(1.005)).toBe(100);
    expect(toSatang(19.99)).toBe(1999);
  });
});

describe("formatting", () => {
  it("shows two decimals and thousands separators", () => {
    expect(formatAmount(1234.5)).toBe("1,234.50");
    expect(formatAmount(0)).toBe("0.00");
    expect(formatAmount(-12.5)).toBe("-12.50");
    expect(formatBaht(1000000)).toBe("฿1,000,000.00");
  });

  it("shows 0.00 for a value that is not a number", () => {
    expect(formatAmount(Number.NaN)).toBe("0.00");
  });
});
