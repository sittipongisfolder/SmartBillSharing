import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChargeLines, ShareBreakdown, ShareStamp } from "@/components/ui/Receipt";

// Issue #60: the stamp on one person's share says "unpaid" only when there is
// something to pay: an open bill with an amount owed.
describe("ShareStamp", () => {
  it("shows no stamp on a draft bill with a share of 0.00", () => {
    expect(ShareStamp({ paid: false, amount: 0, stage: "draft" })).toBeNull();
  });

  it("shows no stamp on a draft bill, whatever the share says", () => {
    expect(ShareStamp({ paid: false, amount: 50, stage: "draft" })).toBeNull();
  });

  it("shows no stamp on an open bill with a share of 0.00", () => {
    expect(ShareStamp({ paid: false, amount: 0, stage: "active" })).toBeNull();
  });

  it("stamps an open bill with an amount owed as unpaid, as before", () => {
    expect(ShareStamp({ paid: false, amount: 120, stage: "active" })?.props.kind).toBe("owe");
  });

  it("stamps a paid share as paid", () => {
    expect(ShareStamp({ paid: true, amount: 80, stage: "active" })?.props.kind).toBe("paid");
  });

  it("still stamps a paid share as paid on a draft bill", () => {
    expect(ShareStamp({ paid: true, amount: 80, stage: "draft" })?.props.kind).toBe("paid");
  });

  it("keeps the old stamp for a caller that passes neither amount nor stage", () => {
    expect(ShareStamp({ paid: false })?.props.kind).toBe("owe");
  });
});

// #93: the Charge lines of a bill, one printed line each.
describe("ChargeLines", () => {
  const discount = { kind: "food_discount", name: "ส่วนลด", value: 100, unit: "baht", amount: 100 } as const;
  const service = { kind: "service_charge", name: "ค่าบริการ", value: 10, unit: "percent", amount: 90 } as const;

  it("prints each line with its amount", () => {
    const text = renderToStaticMarkup(createElement(ChargeLines, { lines: [discount, service] })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(text).toBe("ส่วนลด -100.00 ค่าบริการ 10% 90.00");
  });
});

// #92: the parts of the reader's own Share.
describe("ShareBreakdown", () => {
  const lines = [{ kind: "vat", name: "VAT", value: 7, unit: "percent", amount: 14 } as const];

  it("prints the parts under a name a screen reader can say", () => {
    const html = renderToStaticMarkup(createElement(ShareBreakdown, { lines, row: { amount: 107, parts: { items: 100, lines: [7] } } }));
    expect(html).toContain('role="group" aria-label="ที่มาของยอดของคุณ"');
    expect(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).toBe("รายการ 100.00 VAT 7% 7.00");
  });

  it("prints nothing, not even an empty group, for a Share without parts", () => {
    expect(renderToStaticMarkup(createElement(ShareBreakdown, { lines, row: { amount: 107 } }))).toBe("");
  });
});
