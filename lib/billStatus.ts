// The one rule for a bill's status. The owner paid the shop, so the owner's own
// row never counts; everyone else does, guests included (a guest row has no
// userId). Every route uses this function, so they cannot disagree.

import { idOf } from "@/lib/billAccess";
import { toSatang } from "@/lib/money";

export type BillStatus = "unpaid" | "pending" | "paid";

type ParticipantLike = { userId?: unknown; paymentStatus?: unknown };

/** Older records hold "pending" for a participant who sent a slip: that is paid. */
export function isParticipantPaid(paymentStatus: unknown): boolean {
  return paymentStatus === "paid" || paymentStatus === "pending";
}

/** A share of 0.00 asks nothing of the person: no "unpaid" stamp (#60), and a Guest gets no transfer (#71). */
export function isZeroShare(amount: number): boolean {
  return toSatang(amount) === 0;
}

export function computeBillStatus(
  participants: ReadonlyArray<ParticipantLike> | null | undefined,
  ownerId: unknown,
): BillStatus {
  const owner = idOf(ownerId);
  const others = (participants ?? []).filter((p) => {
    const uid = idOf(p.userId);
    return !(owner && uid && uid === owner);
  });

  // Only the owner is on the bill: nothing is owed.
  if (others.length === 0) return "paid";

  const paid = others.filter((p) => isParticipantPaid(p.paymentStatus)).length;
  if (paid === others.length) return "paid";
  if (paid > 0) return "pending";
  return "unpaid";
}
