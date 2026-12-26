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

/**
 * Whether a refused slip may mean the bill is not as the page shows it: the
 * link ended (403), the bill or the person is gone (404), it is paid or was
 * edited (409), or the slip is short of what is due now (422). Any other
 * refusal is about the picture, the sign-in or our side.
 */
export function refusalNeedsReload(status: number): boolean {
  return status === 403 || status === 404 || status === 409 || status === 422;
}
