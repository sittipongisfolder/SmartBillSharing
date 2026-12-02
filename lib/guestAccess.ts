import GuestAccessLink from "@/models/guestAccessLink";
import { generateToken, hashToken } from "@/lib/tokens";

/** How long a guest's own link to the bill works. */
export const ACCESS_LINK_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
/** A guest may open the invite on a few devices; older links stop working. */
const MAX_ACTIVE_ACCESS_LINKS = 5;

/**
 * A new link for a guest to reach their bill. Every visit to an invite makes
 * one, so only the newest few stay valid.
 */
export async function issueAccessLink(guestId: unknown, billId: unknown): Promise<string> {
  const rawAccessToken = generateToken(32);

  await GuestAccessLink.create({
    guestId,
    billId,
    tokenHash: hashToken(rawAccessToken),
    tokenLast4: rawAccessToken.slice(-4),
    isActive: true,
    expiresAt: new Date(Date.now() + ACCESS_LINK_LIFETIME_MS),
  });

  const stale = await GuestAccessLink.find({ guestId, billId, isActive: true })
    .sort({ createdAt: -1 })
    .skip(MAX_ACTIVE_ACCESS_LINKS)
    .select("_id")
    .lean();
  if (stale.length > 0) {
    await GuestAccessLink.updateMany(
      { _id: { $in: stale.map((row) => row._id) } },
      { $set: { isActive: false } },
    );
  }

  return rawAccessToken;
}
