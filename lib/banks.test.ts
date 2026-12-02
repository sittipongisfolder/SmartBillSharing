import { describe, expect, it } from "vitest";
import { BANKS, findBank, isKnownBank, normalizeBankName } from "@/lib/banks";

describe("banks", () => {
  it("has one entry per bank, each with its own name and id", () => {
    expect(new Set(BANKS.map((b) => b.id)).size).toBe(BANKS.length);
    expect(new Set(BANKS.map((b) => b.name)).size).toBe(BANKS.length);
  });

  it("finds a bank by its stored name or its id", () => {
    expect(findBank("กสิกรไทย")?.id).toBe("kbank");
    expect(findBank("  กสิกรไทย ")?.id).toBe("kbank");
    expect(findBank("KBANK")?.id).toBe("kbank");
  });

  it("reads the misspelt ICBC that the settings page used to offer", () => {
    expect(normalizeBankName("ไอซีบซี (ICBC Thai)")).toBe("ไอซีบีซี (ICBC Thai)");
    expect(isKnownBank("ไอซีบซี (ICBC Thai)")).toBe(true);
  });

  it("leaves an unknown bank as it is, and does not call it known", () => {
    expect(normalizeBankName("ธนาคารสมมติ")).toBe("ธนาคารสมมติ");
    expect(isKnownBank("ธนาคารสมมติ")).toBe(false);
    expect(isKnownBank("")).toBe(false);
    expect(isKnownBank(undefined)).toBe(false);
  });
});
