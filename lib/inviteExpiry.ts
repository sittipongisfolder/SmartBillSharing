/** How long a guest's own link to the bill works. */
export const ACCESS_LINK_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** An invite nobody used stops working a week after it is made. */
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

type InviteTimes = { expiresAt?: Date | null; createdAt?: Date | null; guestId?: unknown };

/**
 * When this invite stops working, or null when it cannot be dated.
 * Invites made before expiry existed have no expiresAt: an unused one runs out
 * one lifetime after createdAt; one a guest already joined through lasts as
 * long as the guest's own link (what the join route sets on a new join).
 */
export function inviteExpiresAt(invite: InviteTimes): Date | null {
  if (invite.expiresAt) return invite.expiresAt;
  if (!invite.createdAt) return null;
  const lifetime = invite.guestId ? ACCESS_LINK_LIFETIME_MS : INVITE_LIFETIME_MS;
  return new Date(invite.createdAt.getTime() + lifetime);
}

/** The one rule for "is this invite past its time", decided when it is read. A row with no date counts as expired. */
export function isInviteExpired(invite: InviteTimes, now: Date = new Date()): boolean {
  const end = inviteExpiresAt(invite);
  if (!end || Number.isNaN(end.getTime())) return true;
  return end.getTime() <= now.getTime();
}
