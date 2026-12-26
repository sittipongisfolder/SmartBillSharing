import { NextResponse } from "next/server";
import { confirmLink } from "@/lib/emailVerification";
import { RATE_LIMITS, clientIp, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { TAKEN_TEXT } from "@/lib/takenField";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MESSAGES = {
  invalid: "ลิงก์ไม่ถูกต้องหรือหมดอายุแล้ว",
  retry: "ระบบขัดข้อง ยังยืนยันไม่สำเร็จ กรุณากดยืนยันอีกครั้ง",
};

/**
 * Creates the account of the mailed link, or marks an older account's address as
 * verified. A POST only: programs that scan mail open links, and opening one must
 * not use it up.
 */
export async function POST(req: Request) {
  const body = ((await req.json().catch(() => null)) ?? {}) as { token?: unknown };
  const token = typeof body.token === "string" ? body.token : "";
  if (token) {
    // Past the limit the link is not looked at, so it still works after the wait.
    const limit = await consumeRateLimit(`verify-email:${clientIp(req.headers)}`, RATE_LIMITS.verifyEmailPerIp);
    if (!limit.allowed) {
      const message = `กดยืนยันหลายครั้งเกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}`;
      return NextResponse.json({ ok: false, message }, { status: 429 });
    }
  }
  const result = token ? await confirmLink(token) : ({ ok: false, reason: "invalid" } as const);

  if (result.ok) return NextResponse.json({ ok: true, kind: result.kind, message: "ยืนยันอีเมลแล้ว" });
  if (result.reason === "taken") {
    const { reason, field } = result;
    return NextResponse.json({ ok: false, reason, field, message: TAKEN_TEXT[field] }, { status: 400 });
  }
  const { reason } = result;
  return NextResponse.json({ ok: false, reason, message: MESSAGES[reason] }, { status: reason === "invalid" ? 400 : 500 });
}
