import { describe, expect, it } from "vitest";
import { parseFallbackItems } from "./ocrFallback";

// Issue #52: the line parser the three old create pages ran over the raw OCR
// text when nothing was ticked in the review. The expected items below were
// worked out by hand from that code's rules (the regex
// ^(?:\d+\.\s+)?(.+?)\s{2,}(\d+)\s+(price)\s*(บาท|฿)?$ and its skip list), not
// from the new module.

const RECEIPT = [
  "ครัวคุณยาย สาขาสยาม",
  "1.  ข้าวผัดกุ้ง   2   160.00",
  "ต้มยำกุ้ง   1   220.00 บาท",
  "ส้มตำไทย  1  60฿",
  "ชาเย็น  3  35.00",
  "Pizza  1  1,250.00",
  "2) Soup   1   50",
  "** Bread  2  30.50",
  "Total   1   599.50",
  "ค่าบริการ  1  54.50",
  "- หมายเหตุ  1  10.00",
  "X  1  10.00",
  "Water  0  20.00",
  "Free  1  0",
  "Single space line 2 10.00",
  "Thank you",
].join("\n");

describe("parseFallbackItems: the lines of a receipt", () => {
  it("returns the items today's parser returns, in order", () => {
    expect(parseFallbackItems(RECEIPT)).toEqual([
      { name: "ข้าวผัดกุ้ง", qty: 2, price: 160 },
      { name: "ต้มยำกุ้ง", qty: 1, price: 220 },
      { name: "ส้มตำไทย", qty: 1, price: 60 },
      { name: "ชาเย็น", qty: 3, price: 35 },
      { name: "Pizza", qty: 1, price: 1250 },
      { name: "Soup", qty: 1, price: 50 },
      { name: "Bread", qty: 2, price: 30.5 },
    ]);
  });

  it("reads Windows line ends the same way", () => {
    expect(parseFallbackItems(RECEIPT.replace(/\n/g, "\r\n"))).toEqual(parseFallbackItems(RECEIPT));
  });

  it("keeps a name to 100 characters", () => {
    const [only] = parseFallbackItems(`${"ก".repeat(150)}  1  10.00`);
    expect(only.name).toBe("ก".repeat(100));
  });

  it("returns nothing for text with no item lines, empty text or blank lines", () => {
    expect(parseFallbackItems("")).toEqual([]);
    expect(parseFallbackItems("\n  \n\t\n")).toEqual([]);
    expect(parseFallbackItems("Total  1  10.00\nวันที่  1  10.00")).toEqual([]);
  });
});

describe("parseFallbackItems: a hostile line", () => {
  const LIMIT_MS = 500;

  function timed(text: string): number {
    const start = performance.now();
    const items = parseFallbackItems(text);
    const took = performance.now() - start;
    expect(Array.isArray(items)).toBe(true);
    return took;
  }

  it("finishes within a fixed time on very long runs of spaces", () => {
    // These two shapes make the unguarded pattern backtrack hardest: spaces
    // that are never followed by the digits and the price it wants.
    expect(timed(`a${" ".repeat(60_000)}x`)).toBeLessThan(LIMIT_MS);
    expect(timed(`a${" ".repeat(60_000)}1`)).toBeLessThan(LIMIT_MS);
    expect(timed(`a  1${" ".repeat(60_000)}x`)).toBeLessThan(LIMIT_MS);
  });

  it("finishes within a fixed time on random whitespace and digits (the stand-in for a fuzz test)", () => {
    // A small seeded generator keeps a failure reproducible.
    let seed = 20261207;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const alphabet = [" ", " ", " ", " ", "\t", " ", "1", "2", ".", ",", "a", "ก", "฿", "\n"];
    for (let round = 0; round < 25; round++) {
      let text = "";
      for (let i = 0; i < 4_000; i++) text += alphabet[Math.floor(next() * alphabet.length)];
      expect(timed(text)).toBeLessThan(LIMIT_MS);
    }
  });

  it("still reads the good lines around a hostile one", () => {
    const text = ["Soup  1  50.00", `a${" ".repeat(60_000)}x`, "Rice  2  20.00"].join("\n");
    expect(parseFallbackItems(text)).toEqual([
      { name: "Soup", qty: 1, price: 50 },
      { name: "Rice", qty: 2, price: 20 },
    ]);
  });
});
