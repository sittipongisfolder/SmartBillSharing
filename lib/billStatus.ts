// The one rule for a bill's status. The owner paid the shop, so the owner's own
// row never counts; everyone else does, guests included (a guest row has no
// userId). Every route uses this function, so they cannot disagree.

import { idOf } from "@/lib/billAccess";
import { fromSatang, subtractSatang, toSatang } from "@/lib/money";

export type BillStatus = "unpaid" | "pending" | "paid";

type ParticipantLike = { userId?: unknown; paymentStatus?: unknown };

/** Older records hold "pending" for a participant who sent a slip: that is paid. */
export function isParticipantPaid(paymentStatus: unknown): boolean {
  return paymentStatus === "paid" || paymentStatus === "pending";
}

/**
 * Whether the row is the bill creator's own. False when either side is empty: a
 * Guest row has no userId, and it must not match a bill whose creator is missing.
 */
export function isOwnerRow(row: { userId?: unknown }, createdBy: unknown): boolean {
  const owner = idOf(createdBy);
  return owner !== "" && idOf(row.userId) === owner;
}

/** isOwnerRow negated, for an `$expr` over unwound rows. */
export const NOT_OWNER_ROW = {
  $or: [
    { $eq: [{ $ifNull: ["$createdBy", null] }, null] },
    { $ne: ["$participants.userId", "$createdBy"] },
  ],
};

/** A share of 0.00 asks nothing of the person: no "unpaid" stamp (#60), and a Guest gets no transfer (#71). */
export function isZeroShare(amount: number): boolean {
  return toSatang(amount) === 0;
}

export function computeBillStatus(
  participants: ReadonlyArray<ParticipantLike> | null | undefined,
  ownerId: unknown,
): BillStatus {
  const others = (participants ?? []).filter((p) => !isOwnerRow(p, ownerId));

  // Only the owner is on the bill: nothing is owed.
  if (others.length === 0) return "paid";

  const paid = others.filter((p) => isParticipantPaid(p.paymentStatus)).length;
  if (paid === others.length) return "paid";
  if (paid > 0) return "pending";
  return "unpaid";
}

// The one rule for what a person still owes. `paidAmount` is the part of the
// share counted as received; the person owes the rest. Compared in satang.

/** The money fields of a participant row, stored or about to be. */
export type ShareRow = {
  amount?: unknown;
  paidAmount?: number | null;
  paymentStatus?: unknown;
  paidAt?: Date;
};

const satangOf = (amount: unknown) => toSatang(Number(amount) || 0);

/**
 * How much of the share was counted as received. A row written before
 * `paidAmount` existed was paid in full or not at all, because the share of a
 * paid person could not change then.
 */
export function paidAmountOf(row: ShareRow): number {
  if (typeof row.paidAmount === "number") return fromSatang(satangOf(row.paidAmount));
  return isParticipantPaid(row.paymentStatus) ? fromSatang(satangOf(row.amount)) : 0;
}

/** What the person still has to send; 0 when the share is covered or overpaid. */
export function amountDue(row: ShareRow): number {
  return fromSatang(Math.max(0, subtractSatang(satangOf(row.amount), satangOf(paidAmountOf(row)))));
}

export function isFullyPaid(row: ShareRow): boolean {
  return amountDue(row) === 0;
}

/** What a reader shows for a row. The owner paid the shop, so the owner owes nothing. */
export function paidAndDue(row: ShareRow, ownersOwn: boolean): { paidAmount: number; due: number } {
  if (ownersOwn) return { paidAmount: fromSatang(satangOf(row.amount)), due: 0 };
  return { paidAmount: paidAmountOf(row), due: amountDue(row) };
}

/** The same rule for a MongoDB aggregation over unwound rows that are "unpaid". */
export const DUE_OF_UNPAID_ROW = {
  $max: [0, { $subtract: ["$participants.amount", { $ifNull: ["$participants.paidAmount", 0] }] }],
};

/**
 * Sets the status and `paidAt` from what is counted. Every writer of a payment
 * or a share ends here. To change the share use changeShare: on an old row the
 * paid amount has to be read before the share moves.
 */
export function reconcilePaid(row: ShareRow, ownersOwn: boolean): void {
  // Nothing is counted on the owner's row: a number there would turn into a
  // debt to themselves the next time their share is raised.
  row.paidAmount = ownersOwn ? undefined : paidAmountOf(row);
  if (ownersOwn || isFullyPaid(row)) {
    row.paymentStatus = "paid";
    row.paidAt = row.paidAt ?? new Date();
  } else {
    row.paymentStatus = "unpaid";
    row.paidAt = undefined;
  }
}

/** Gives the row a new share. What was counted stays: the person owes, or is owed, the difference. */
export function changeShare(row: ShareRow, amount: number, ownersOwn: boolean): void {
  row.paidAmount = paidAmountOf(row);
  row.amount = amount;
  reconcilePaid(row, ownersOwn);
}

/** "Mark paid" counts the whole share. A row already paid keeps what it has, which may be more. */
export function markPaidByHand(row: ShareRow, ownersOwn: boolean): void {
  if (!isParticipantPaid(row.paymentStatus)) row.paidAmount = fromSatang(satangOf(row.amount));
  reconcilePaid(row, ownersOwn);
}

/** "Mark unpaid" starts over: nothing is counted. */
export function markUnpaidByHand(row: ShareRow, ownersOwn: boolean): void {
  row.paidAmount = 0;
  reconcilePaid(row, ownersOwn);
}
