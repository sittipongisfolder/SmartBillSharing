// Rate limiting on the database the app already has: no extra service to run.
// A fixed window per key: the first hit opens the window, the counter is
// removed when it ends.

import { connectMongoDB } from "@/lib/mongodb";
import RateLimit from "@/models/rateLimit";
import { isDuplicateKeyError } from "@/lib/validation";

export type RateLimitResult = {
  allowed: boolean;
  /** Seconds until the window ends; 0 when allowed. */
  retryAfterSeconds: number;
};

export type RateLimitRule = { limit: number; windowSeconds: number };

/** The limits in one place, so a page and its API cannot drift apart. */
export const RATE_LIMITS = {
  loginPerEmail: { limit: 10, windowSeconds: 15 * 60 },
  loginPerIp: { limit: 40, windowSeconds: 15 * 60 },
  /** One audit row per refused account per window (see loginBlockedAudit). */
  loginBlockedAuditPerEmail: { limit: 1, windowSeconds: 15 * 60 },
  /** One audit row per refused address per window, whatever accounts it tried. */
  loginBlockedAuditPerIp: { limit: 1, windowSeconds: 15 * 60 },
  registerPerIp: { limit: 20, windowSeconds: 60 * 60 },
  /** Mails to one address about a registration: register and send-again together. */
  verificationMailPerEmail: { limit: 3, windowSeconds: 60 * 60 },
  /** All verification mails of the whole site, so the mail account keeps room for password resets. */
  verificationMailPerDay: { limit: 300, windowSeconds: 24 * 60 * 60 },
  resendVerificationPerIp: { limit: 10, windowSeconds: 60 * 60 },
  verifyEmailPerIp: { limit: 20, windowSeconds: 60 * 60 },
  accountVerificationPerUser: { limit: 3, windowSeconds: 60 * 60 },
  forgotPasswordPerEmail: { limit: 3, windowSeconds: 60 * 60 },
  forgotPasswordPerIp: { limit: 10, windowSeconds: 60 * 60 },
  resetPasswordPerIp: { limit: 10, windowSeconds: 60 * 60 },
  changePasswordPerUser: { limit: 10, windowSeconds: 60 * 60 },
  lineLinkPerLineUser: { limit: 5, windowSeconds: 10 * 60 },
  friendRequestPerPair: { limit: 3, windowSeconds: 24 * 60 * 60 },
  friendRequestPerUser: { limit: 30, windowSeconds: 60 * 60 },
  ocrPerUser: { limit: 30, windowSeconds: 60 * 60 },
  slipCheckPerActor: { limit: 10, windowSeconds: 10 * 60 },
  guestJoinPerIp: { limit: 60, windowSeconds: 60 * 60 },
  userSearchPerUser: { limit: 120, windowSeconds: 10 * 60 },
  /** All Admins together: about 60 an hour of the 500 Admin API calls that Cloudinary's free plan allows. */
  quotaCheckAllAdmins: { limit: 10, windowSeconds: 10 * 60 },
} as const satisfies Record<string, RateLimitRule>;

/**
 * Counts one hit on `key` and says whether it is still within the rule.
 * When the database cannot be reached the hit is allowed: a limiter that is
 * down must not lock every user out.
 */
export async function consumeRateLimit(key: string, rule: RateLimitRule): Promise<RateLimitResult> {
  const now = new Date();
  const windowEnd = new Date(now.getTime() + rule.windowSeconds * 1000);

  try {
    await connectMongoDB();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // A window that has ended but was not removed yet must not count.
        await RateLimit.deleteOne({ key, expiresAt: { $lte: now } });

        const doc = await RateLimit.findOneAndUpdate(
          { key },
          { $inc: { count: 1 }, $setOnInsert: { expiresAt: windowEnd } },
          { upsert: true, returnDocument: "after" },
        ).lean();

        const count = doc?.count ?? 1;
        if (count <= rule.limit) return { allowed: true, retryAfterSeconds: 0 };

        const endsAt = doc?.expiresAt ? new Date(doc.expiresAt).getTime() : windowEnd.getTime();
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((endsAt - now.getTime()) / 1000)),
        };
      } catch (error) {
        // Two first hits at once: both try to insert, one loses. Count it again.
        if (attempt === 0 && isDuplicateKeyError(error)) continue;
        throw error;
      }
    }
  } catch (error) {
    console.error("Rate limit check failed:", error);
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

/** Whether the counter is already at its limit, without adding a hit. */
export async function isRateLimited(key: string, rule: RateLimitRule): Promise<boolean> {
  try {
    await connectMongoDB();
    const doc = await RateLimit.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
    return (doc?.count ?? 0) >= rule.limit;
  } catch (error) {
    console.error("Rate limit read failed:", error);
    return false;
  }
}

/** Takes one hit back, for a caller that counted first and then did nothing. */
export async function giveBackRateLimit(key: string): Promise<void> {
  try {
    await connectMongoDB();
    await RateLimit.updateOne({ key, count: { $gt: 0 } }, { $inc: { count: -1 } });
  } catch (error) {
    console.error("Rate limit give-back failed:", error);
  }
}

export async function clearRateLimit(key: string): Promise<void> {
  try {
    await connectMongoDB();
    await RateLimit.deleteOne({ key });
  } catch (error) {
    console.error("Rate limit clear failed:", error);
  }
}

/** The caller's address as the proxy reports it; "unknown" when it does not. */
export function clientIp(headers: { get(name: string): string | null } | Record<string, unknown> | undefined): string {
  if (!headers) return "unknown";
  const read = (name: string): string => {
    if (typeof (headers as { get?: unknown }).get === "function") {
      return (headers as { get(n: string): string | null }).get(name) ?? "";
    }
    const value = (headers as Record<string, unknown>)[name];
    return Array.isArray(value) ? String(value[0] ?? "") : typeof value === "string" ? value : "";
  };
  const forwarded = read("x-forwarded-for").split(",")[0]?.trim();
  return forwarded || read("x-real-ip").trim() || "unknown";
}

export function minutesText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `${minutes} นาที`;
}
