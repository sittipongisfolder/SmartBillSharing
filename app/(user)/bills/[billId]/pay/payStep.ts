import { isZeroShare } from "@/lib/billStatus";

/** What the pay page offers the person: the paid panel, "nothing owed", the transfer and slip steps, or none of them. */
export type PayStep = "paid" | "nothingOwed" | "transfer" | "none";

export function payStep({
  isGuest,
  paid,
  isDraft,
  notOnBill,
  share,
}: {
  isGuest: boolean;
  paid: boolean;
  isDraft: boolean;
  notOnBill: boolean;
  share: number;
}): PayStep {
  if (paid) return "paid";
  if (isDraft || notOnBill) return "none";
  // Issue #71 settles a 0.00 share for a Guest only.
  return isGuest && isZeroShare(share) ? "nothingOwed" : "transfer";
}
