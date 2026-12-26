import { describe, expect, it } from "vitest";
import { payStep, refusalNeedsReload } from "./payStep";

// Issue #71, decided on 7 Dec 2026: a Guest with a 0.00 share on an open bill
// owes nothing, so the pay page offers no transfer. Everyone else as before.
const GUEST = { isGuest: true, paid: false, isDraft: false, notOnBill: false, share: 0 };

describe("what the pay page offers", () => {
  it("tells a Guest with a 0.00 share that nothing is owed", () => {
    expect(payStep(GUEST)).toBe("nothingOwed");
  });

  it("offers a Guest the transfer for any amount owed, one satang included", () => {
    expect(payStep({ ...GUEST, share: 0.01 })).toBe("transfer");
    expect(payStep({ ...GUEST, share: 120 })).toBe("transfer");
  });

  it("keeps a Guest who paid on the paid panel, whatever the share is now", () => {
    expect(payStep({ ...GUEST, paid: true })).toBe("paid");
    expect(payStep({ ...GUEST, paid: true, share: 50 })).toBe("paid");
  });

  it("offers nothing on a draft: the owner may still change the share", () => {
    expect(payStep({ ...GUEST, isDraft: true })).toBe("none");
    expect(payStep({ ...GUEST, isDraft: true, share: 120 })).toBe("none");
  });

  it("changes nothing for a signed-in member", () => {
    const member = { ...GUEST, isGuest: false };
    expect(payStep(member)).toBe("transfer");
    expect(payStep({ ...member, share: 120 })).toBe("transfer");
    expect(payStep({ ...member, notOnBill: true })).toBe("none");
    expect(payStep({ ...member, paid: true })).toBe("paid");
  });
});

// Issue #39 (spec #13, Q8): the page loads the bill again after a refusal that
// may say the amount or the state changed.
describe("a refused slip after which the bill is loaded again", () => {
  it.each([
    [403, "the guest link ended"],
    [404, "the bill or the person is gone"],
    [409, "already paid, slip used, or the share changed meanwhile"],
    [422, "the slip is short of what is due now"],
  ])("%i: %s", (status) => expect(refusalNeedsReload(status)).toBe(true));

  it.each([
    [400, "an unreadable picture"],
    [401, "signed out"],
    [413, "too large"],
    [429, "too many tries"],
    [500, "our error"],
    [502, "the slip service is down"],
  ])("%i: %s changes nothing on the bill", (status) => expect(refusalNeedsReload(status)).toBe(false));
});
