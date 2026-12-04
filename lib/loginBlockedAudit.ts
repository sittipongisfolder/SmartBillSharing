import { RATE_LIMITS, consumeRateLimit } from "@/lib/rateLimit";
import { recordAudit } from "@/lib/audit";
import { maskTypedEmail } from "@/lib/auditMeta";

/** The reason stored on a LOGIN_BLOCKED row for a sign-in the rate limit refused. */
export const TOO_MANY_TRIES = "too many tries";

/**
 * Records a sign-in refused by the rate limit, once per window: per account
 * when refused by the account's own limit (no `ip`), per IP when refused by
 * the IP's limit (`ip` given). The two are independent, so an account already
 * on the trail does not hide the IP-level block. The first refusal opens a
 * one-hit counter on the rate-limit store (atomic, so refusals sent at once
 * still write one row); later ones in the same window find it used up and
 * write nothing. The email is masked as for an unknown account, because it
 * was never checked against the accounts.
 */
export async function auditLoginRefused(email: string, ip?: string): Promise<void> {
  const firstInWindow = ip
    ? // One IP trying many accounts writes one row, not one each.
      await consumeRateLimit(`login:blocked-audit:ip:${ip}`, RATE_LIMITS.loginBlockedAuditPerIp)
    : await consumeRateLimit(`login:blocked-audit:${email}`, RATE_LIMITS.loginBlockedAuditPerEmail);
  if (!firstInWindow.allowed) return;
  await recordAudit({
    actor: { kind: "system" },
    action: "LOGIN_BLOCKED",
    targetType: "user",
    targetId: null,
    meta: { email: maskTypedEmail(email), reason: TOO_MANY_TRIES },
  });
}
