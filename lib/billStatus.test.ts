import { describe, expect, it } from "vitest";
import {
  amountDue,
  changeShare,
  computeBillStatus,
  isFullyPaid,
  markPaidByHand,
  markUnpaidByHand,
  paidAmountOf,
  paidAndDue,
  reconcilePaid,
  isOwnerRow,
  isZeroShare,
  type ShareRow,
} from "@/lib/billStatus";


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

const PAID_AT = new Date("2026-12-01T05:00:00Z");

describe("paidAmountOf, amountDue and isFullyPaid", () => {
  it.each<[string, ShareRow, number, number]>([
    ["paid 100, share raised to 150", { amount: 150, paidAmount: 100, paymentStatus: "unpaid" }, 100, 50],
    ["paid 100, share lowered to 70", { amount: 70, paidAmount: 100, paymentStatus: "paid" }, 100, 0],
    ["an old paid row has no paidAmount", { amount: 100, paymentStatus: "paid" }, 100, 0],
    ["an old row with the retired status pending", { amount: 100, paymentStatus: "pending" }, 100, 0],
    ["an old unpaid row", { amount: 100, paymentStatus: "unpaid" }, 0, 100],
    ["an old row without a status", { amount: 100 }, 0, 100],
    ["a stored 0 is an amount, not a missing one", { amount: 100, paidAmount: 0, paymentStatus: "paid" }, 0, 100],
    ["a paidAmount of null is a missing one", { amount: 100, paidAmount: null, paymentStatus: "paid" }, 100, 0],
    ["a share of 0", { amount: 0, paymentStatus: "paid" }, 0, 0],
    ["one satang short", { amount: 33.34, paidAmount: 33.33, paymentStatus: "unpaid" }, 33.33, 0.01],
    ["amounts that are not exact in binary", { amount: 0.3, paidAmount: 0.1, paymentStatus: "unpaid" }, 0.1, 0.2],
    ["a share stored with more than two decimals", { amount: 33.333333, paymentStatus: "paid" }, 33.33, 0],
  ])("%s", (_name, row, paid, due) => {
    expect(paidAmountOf(row)).toBe(paid);
    expect(amountDue(row)).toBe(due);
    expect(isFullyPaid(row)).toBe(due === 0);
  });
});

describe("paidAndDue", () => {
  it("is the row's own paid amount and due", () => {
    expect(paidAndDue({ amount: 150, paidAmount: 100, paymentStatus: "unpaid" }, false)).toEqual({ paidAmount: 100, due: 50 });
  });
  it("the owner owes nothing, whatever an old row says", () => {
    expect(paidAndDue({ amount: 100, paymentStatus: "unpaid" }, true)).toEqual({ paidAmount: 100, due: 0 });
  });
});

describe("reconcilePaid", () => {
  const reconciled = (row: ShareRow, isOwner = false) => {
    reconcilePaid(row, isOwner);
    return row;
  };
  it("is unpaid while something is due, and forgets when it was paid", () => {
    expect(reconciled({ amount: 150, paidAmount: 100, paymentStatus: "paid", paidAt: PAID_AT })).toEqual({ amount: 150, paidAmount: 100, paymentStatus: "unpaid", paidAt: undefined });
  });
  it("is paid when covered, and keeps the time it was paid", () => {
    expect(reconciled({ amount: 70, paidAmount: 100, paymentStatus: "paid", paidAt: PAID_AT })).toEqual({ amount: 70, paidAmount: 100, paymentStatus: "paid", paidAt: PAID_AT });
  });
  it("a share of 0 is paid from now", () => {
    expect(reconciled({ amount: 0, paymentStatus: "unpaid" })).toEqual({ amount: 0, paidAmount: 0, paymentStatus: "paid", paidAt: expect.any(Date) });
  });
  it("the owner's row is always paid and counts nothing", () => {
    expect(reconciled({ amount: 200, paidAmount: 100, paymentStatus: "unpaid", paidAt: PAID_AT }, true)).toEqual({ amount: 200, paidAmount: undefined, paymentStatus: "paid", paidAt: PAID_AT });
  });
});

describe("changeShare", () => {
  it("an old paid row keeps what it was paid at, not the new share", () => {
    const row: ShareRow = { amount: 100, paymentStatus: "paid", paidAt: PAID_AT };
    changeShare(row, 150, false);
    expect(row).toEqual({ amount: 150, paidAmount: 100, paymentStatus: "unpaid", paidAt: undefined });
  });
});

describe("marking by hand", () => {
  it("paid counts the whole share and keeps an overpayment", () => {
    const short: ShareRow = { amount: 150, paidAmount: 100, paymentStatus: "unpaid" };
    markPaidByHand(short, false);
    expect(short).toMatchObject({ paidAmount: 150, paymentStatus: "paid" });
    const over: ShareRow = { amount: 70, paidAmount: 100, paymentStatus: "paid", paidAt: PAID_AT };
    markPaidByHand(over, false);
    expect(over).toEqual({ amount: 70, paidAmount: 100, paymentStatus: "paid", paidAt: PAID_AT });
  });
  it("unpaid counts nothing", () => {
    const row: ShareRow = { amount: 100, paymentStatus: "paid", paidAt: PAID_AT };
    markUnpaidByHand(row, false);
    expect(row).toEqual({ amount: 100, paidAmount: 0, paymentStatus: "unpaid", paidAt: undefined });
  });
});

describe("isOwnerRow", () => {
  it.each([
    ["the creator's row", { userId: OWNER }, OWNER, true],
    ["another person's row", { userId: ANN }, OWNER, false],
    ["a Guest row", {}, OWNER, false],
    ["a Guest row, creator missing", {}, undefined, false],
    ["a user row, creator missing", { userId: ANN }, null, false],
  ])("%s", (_name, row, createdBy, is) => {
    expect(isOwnerRow(row, createdBy)).toBe(is);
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
