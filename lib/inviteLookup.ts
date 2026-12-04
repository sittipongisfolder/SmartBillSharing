import Invite from "@/models/invite";
import { getInviteIdFromPublicToken, hashToken } from "@/lib/tokens";
import { isObjectIdString } from "@/lib/validation";
import { isInviteExpired } from "@/lib/inviteExpiry";

/** An invite is found by the id inside a public token, else by the hash of the raw token. */
function usableInviteFilter(token: string) {
  const inviteId = getInviteIdFromPublicToken(token);
  return inviteId && isObjectIdString(inviteId)
    ? { _id: inviteId, revoked: false }
    : { tokenHash: hashToken(token), revoked: false };
}

/**
 * The invite as a Mongoose document (the join route saves it). Null when
 * missing, revoked or expired. Expiry is decided in code, not in the query, so
 * an invite made before expiry existed counts too.
 */
export async function findUsableInvite(token: string) {
  const found = await Invite.findOne(usableInviteFilter(token));
  return found && !isInviteExpired(found) ? found : null;
}

/** The same lookup as a plain object, for pages that only read. */
export async function findUsableInviteLean(token: string) {
  const found = await Invite.findOne(usableInviteFilter(token)).lean();
  return found && !isInviteExpired(found) ? found : null;
}
