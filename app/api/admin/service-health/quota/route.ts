import { NextResponse } from "next/server";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { consumeRateLimit, minutesText, RATE_LIMITS } from "@/lib/rateLimit";
import { checkQuotas } from "@/lib/serviceQuota";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

/** Asks the providers for what is left of their quota, stores it and answers with it. */
export async function POST() {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  // One counter for all Admins: it is the providers that must not be flooded.
  const limit = await consumeRateLimit("quota-check", RATE_LIMITS.quotaCheckAllAdmins);
  if (!limit.allowed) {
    return NextResponse.json(
      { ok: false, error: `ตรวจโควตาถี่เกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}` },
      { status: 429, ...NO_STORE },
    );
  }

  return NextResponse.json({ ok: true, checks: await checkQuotas() }, NO_STORE);
}
