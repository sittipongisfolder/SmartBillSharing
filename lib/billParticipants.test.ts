import { describe, expect, it } from "vitest";
import { MAX_BILL_TOTAL, checkShares, isSplitType } from "@/lib/billParticipants";

describe("checkShares", () => {
  it("accepts shares that add up to the total to the satang", () => {
    expect(checkShares([33.34, 33.33, 33.33], 100)).toEqual({ ok: true });
    expect(checkShares(["50.00", 50], 100)).toEqual({ ok: true });
  });

  it("refuses a sum a satang off, a negative share, a total of 0 and a total over the limit", () => {
    expect(checkShares([33.33, 33.33, 33.33], 100).ok).toBe(false);
    expect(checkShares([150, -50], 100).ok).toBe(false);
    expect(checkShares([0], 0).ok).toBe(false);
    expect(checkShares([MAX_BILL_TOTAL + 1], MAX_BILL_TOTAL + 1).ok).toBe(false);
    expect(checkShares([], 100).ok).toBe(false);
  });
});

describe("isSplitType", () => {
  it("knows the three ways of splitting and nothing else", () => {
    expect(["equal", "percentage", "personal"].every(isSplitType)).toBe(true);
    expect(isSplitType("Equal")).toBe(false);
    expect(isSplitType(undefined)).toBe(false);
  });
});
