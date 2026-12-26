import { describe, expect, it } from "vitest";
import { computeBillStatus, isZeroShare } from "@/lib/billStatus";

const OWNER = "507f1f77bcf86cd799439011";
const ANN = "507f1f77bcf86cd799439012";
const BOB = "507f1f77bcf86cd799439013";

const owner = { userId: OWNER, paymentStatus: "paid" };

describe("computeBillStatus", () => {
  it("is paid when only the owner is on the bill", () => {
    expect(computeBillStatus([owner], OWNER)).toBe("paid");
    expect(computeBillStatus([], OWNER)).toBe("paid");
  });

  it("is unpaid when nobody but the owner has paid", () => {
    expect(
      computeBillStatus([owner, { userId: ANN, paymentStatus: "unpaid" }, { userId: BOB }], OWNER),
    ).toBe("unpaid");
  });

  it("is pending when some of the others have paid", () => {
    expect(
      computeBillStatus(
        [owner, { userId: ANN, paymentStatus: "paid" }, { userId: BOB, paymentStatus: "unpaid" }],
        OWNER,
      ),
    ).toBe("pending");
  });

  it("is paid when all the others have paid, whatever the owner's row says", () => {
    expect(
      computeBillStatus(
        [
          { userId: OWNER, paymentStatus: "unpaid" },
          { userId: ANN, paymentStatus: "paid" },
        ],
        OWNER,
      ),
    ).toBe("paid");
  });

  it("counts a guest, who has no userId", () => {
    expect(
      computeBillStatus(
        [owner, { userId: ANN, paymentStatus: "paid" }, { paymentStatus: "unpaid" }],
        OWNER,
      ),
    ).toBe("pending");
    expect(computeBillStatus([owner, { paymentStatus: "paid" }], OWNER)).toBe("paid");
  });

  it("reads an old 'pending' participant as paid", () => {
    expect(computeBillStatus([owner, { userId: ANN, paymentStatus: "pending" }], OWNER)).toBe("paid");
  });

  it("accepts an ObjectId-like or populated owner and userId", () => {
    const ownerDoc = { _id: { toString: () => OWNER } };
    expect(
      computeBillStatus(
        [{ userId: { _id: OWNER, name: "o" }, paymentStatus: "paid" }, { userId: ANN, paymentStatus: "unpaid" }],
        ownerDoc,
      ),
    ).toBe("unpaid");
  });
});

describe("isZeroShare", () => {
  // The same satang rule that settles a share when a bill is published.
  it.each([
    [0, true],
    [0.004, true],
    [0.01, false],
    [120, false],
    [Number.NaN, true],
  ])("%s baht: %s", (amount, zero) => {
    expect(isZeroShare(amount)).toBe(zero);
  });
});
