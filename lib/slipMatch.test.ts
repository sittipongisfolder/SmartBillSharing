import { describe, expect, it } from "vitest";
import { maskedMatch } from "@/lib/slipMatch";

describe("maskedMatch, same length", () => {
  it("accepts a phone whose shown digits match", () => {
    expect(maskedMatch("086xxx7894", "0861237894")).toBe(true);
    expect(maskedMatch("086-xxx-7894", "086 123 7894")).toBe(true);
  });

  it("refuses a phone that differs in a shown digit", () => {
    expect(maskedMatch("086xxx7894", "0861237895")).toBe(false);
    expect(maskedMatch("086xxx7894", "0961237894")).toBe(false);
  });

  it("accepts a bank account whose shown middle digits match", () => {
    // xxx-x-x3109-x is ten characters: digits 6-9 are 3109
    expect(maskedMatch("xxx-x-x3109-x", "1234531097")).toBe(true);
  });

  it("refuses a bank account whose middle digits differ", () => {
    expect(maskedMatch("xxx-x-x3109-x", "1234567890")).toBe(false);
  });

  it("refuses a mask of the right length that shows no digit, or too few", () => {
    // Ten x's have the length of every phone number: that proves nothing.
    expect(maskedMatch("xxxxxxxxxx", "0861237894")).toBe(false);
    expect(maskedMatch("xxxxxxx894", "0861237894")).toBe(false);
  });

  it("compares unmasked numbers exactly", () => {
    expect(maskedMatch("0861237894", "0861237894")).toBe(true);
    expect(maskedMatch("0861237894", "0861237890")).toBe(false);
  });
});

describe("maskedMatch, different length", () => {
  it("refuses a number that does not hold the shown digits", () => {
    // A mask starting and ending with x used to match every number.
    expect(maskedMatch("xxx-x-x3109-x", "123456789012")).toBe(false);
  });

  it("accepts a longer number that holds the shown digits in place", () => {
    expect(maskedMatch("xxx-x-x3109-x", "123456310975")).toBe(true);
  });

  it("keeps the first and last shown digits anchored", () => {
    expect(maskedMatch("086xxxx7894", "0861237894")).toBe(true);
    expect(maskedMatch("086xxxx7894", "9861237894")).toBe(false);
    expect(maskedMatch("086xxxx7894", "0861237899")).toBe(false);
  });

  it("refuses when the slip shows fewer than four digits", () => {
    expect(maskedMatch("xxxxxx12", "99999999912")).toBe(false);
    expect(maskedMatch("xxxxxxxxxxxxx", "0861237894")).toBe(false);
  });
});

describe("maskedMatch, missing values", () => {
  it("refuses an empty mask or number", () => {
    expect(maskedMatch("", "0861237894")).toBe(false);
    expect(maskedMatch("086xxx7894", "")).toBe(false);
  });
});
