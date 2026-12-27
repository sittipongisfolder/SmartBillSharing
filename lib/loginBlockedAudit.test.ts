import { beforeEach, describe, expect, it, vi } from "vitest";

const hits = new Map<string, number>();
const recordAudit = vi.fn();

// An in-memory stand-in for the rate-limit store: same rule, first hit allowed.
vi.mock("@/lib/rateLimit", () => ({
  RATE_LIMITS: {
    loginBlockedAuditPerEmail: { limit: 1, windowSeconds: 900 },
    loginBlockedAuditPerIp: { limit: 1, windowSeconds: 900 },
  },
  consumeRateLimit: async (key: string, rule: { limit: number }) => {
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    return { allowed: n <= rule.limit, retryAfterSeconds: 0 };
  },
}));
vi.mock("@/lib/audit", () => ({ recordAudit: (...a: unknown[]) => recordAudit(...a) }));

import { auditLoginRefused } from "@/lib/loginBlockedAudit";

beforeEach(() => {
  hits.clear();
  recordAudit.mockClear();
});

describe("auditLoginRefused", () => {
  it("writes one LOGIN_BLOCKED row with the reason and a masked address", async () => {
    await auditLoginRefused("somchai@mail.com");
    expect(recordAudit).toHaveBeenCalledTimes(1);
    const row = recordAudit.mock.calls[0][0];
    expect(row.action).toBe("LOGIN_BLOCKED");
    expect(row.meta.reason).toBe("too many tries");
    expect(row.meta.email).toBe("s***@mail.com");
  });

  it("does not flood the trail: many refusals of one account in a window write one row", async () => {
    for (let i = 0; i < 25; i += 1) await auditLoginRefused("somchai@mail.com");
    expect(recordAudit).toHaveBeenCalledTimes(1);
  });

  it("writes a row for each different account", async () => {
    await auditLoginRefused("a@mail.com");
    await auditLoginRefused("b@mail.com");
    expect(recordAudit).toHaveBeenCalledTimes(2);
  });
});

describe("auditLoginRefused with an address", () => {
  it("writes one row for one address trying many accounts", async () => {
    for (let i = 0; i < 25; i += 1) await auditLoginRefused(`user${i}@mail.com`, "203.0.113.7");
    expect(recordAudit).toHaveBeenCalledTimes(1);
  });

  it("an account's own block does not hide the address block that follows", async () => {
    await auditLoginRefused("x@mail.com");
    await auditLoginRefused("x@mail.com", "203.0.113.7");
    expect(recordAudit).toHaveBeenCalledTimes(2);
    await auditLoginRefused("y@mail.com", "203.0.113.7");
    expect(recordAudit).toHaveBeenCalledTimes(2);
  });

  it("writes a row for each different address", async () => {
    await auditLoginRefused("a@mail.com", "203.0.113.7");
    await auditLoginRefused("b@mail.com", "203.0.113.8");
    expect(recordAudit).toHaveBeenCalledTimes(2);
  });
});
