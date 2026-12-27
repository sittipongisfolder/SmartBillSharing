import { describe, expect, it } from "vitest";
import { normalizeMoneyText } from "@/lib/money";
import { draftOnFocus } from "@/lib/moneyInputDraft";

/** What a person does: focus the field, then press keys one at a time. */
function typeAsPerson(value: number | "", derived: boolean, keys: string): string[] {
  let text = draftOnFocus(value, derived);
  const seen: string[] = [];
  for (const ch of keys) {
    text = normalizeMoneyText(text + ch);
    seen.push(text);
  }
  return seen;
}

describe("a money field's text when it gets focus", () => {
  it("starts empty for a derived value, so typing 10 gives 10 (not 10010 or 1033.33)", () => {
    expect(typeAsPerson(100, true, "10")).toEqual(["1", "10"]);
  });

  it("starts empty for a derived baht amount, so typing 250 gives 250", () => {
    expect(typeAsPerson(149.88, true, "250")).toEqual(["2", "25", "250"]);
  });

  it("keeps a typed value to edit, as a plain number", () => {
    expect(draftOnFocus(200, false)).toBe("200");
    expect(typeAsPerson(12.5, false, "5")).toEqual(["12.55"]);
  });

  it("shows nothing for an empty field, derived or not", () => {
    expect(draftOnFocus("", false)).toBe("");
    expect(draftOnFocus("", true)).toBe("");
  });

  it("passes a partial decimal through as typed", () => {
    expect(typeAsPerson(33.33, true, "12.")).toEqual(["1", "12", "12."]);
  });
});
