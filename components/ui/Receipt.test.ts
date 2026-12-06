import { describe, expect, it } from "vitest";
import { ShareStamp } from "@/components/ui/Receipt";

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
