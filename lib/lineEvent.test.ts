import { describe, expect, it } from "vitest";
import { asLineString } from "@/lib/lineEvent";

describe("asLineString", () => {
  it("accepts a LINE user id", () => {
    expect(asLineString("U1234567890abcdef1234567890abcdef")).toBe("U1234567890abcdef1234567890abcdef");
  });

  it("refuses an object, so no Mongo operator can reach a query", () => {
    expect(asLineString({ $ne: null })).toBeNull();
    expect(asLineString({ $gt: "" })).toBeNull();
  });

  it("refuses an array, a number, null, undefined and an empty string", () => {
    for (const v of [["U1"], 5, null, undefined, ""]) expect(asLineString(v)).toBeNull();
  });
});
