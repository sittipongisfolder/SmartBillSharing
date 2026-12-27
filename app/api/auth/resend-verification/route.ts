import { NextResponse } from "next/server";
import { afterResponse } from "@/lib/afterResponse";
import { logErrorCodes } from "@/lib/errorCodes";
import { isEmailAddress } from "@/lib/emailAddress";
import { buildVerifyEmailUrl, renewPendingRegistration } from "@/lib/emailVerification";
import { isEmailConfigured, sendRegistrationConfirmEmail } from "@/lib/mailer";
import { RATE_LIMITS, clientIp, consumeRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The mail is sent after the answer, within this limit (as in register).
export const maxDuration = 60;

/**
 * Mails a new link for a pending registration. The answer is the same whether
 * the address has one or not and whether a limit was reached, and it is given
 * before anything about the address is read, so its time tells nothing either.
 */
export async function POST(req: Request) {
  const body = ((await req.json().catch(() => null)) ?? {}) as { email?: unknown };
  // Written as register stores it.
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  if (!isEmailAddress(email)) {
    return NextResponse.json({ ok: false, message: "กรุณากรอกอีเมลให้ถูกต้อง" }, { status: 400 });
  }

  // The new link could not be mailed, and the old one would stop working.
  if (process.env.NODE_ENV === "production" && !isEmailConfigured()) {
    console.error("Sending a link again refused: SMTP is not configured.");
    return NextResponse.json({ ok: false, message: "ระบบอีเมลยังไม่พร้อม กรุณาลองใหม่ภายหลัง" }, { status: 503 });
  }

  const byIp = await consumeRateLimit(`resend-verification:${clientIp(req.headers)}`, RATE_LIMITS.resendVerificationPerIp);
  if (byIp.allowed) {
    afterResponse("Sending the registration link again", async () => {
      const link = await renewPendingRegistration(email);
      if (!link) return;
      const { token, name, bankAccountNumber, putBack } = link;
      try {
        await sendRegistrationConfirmEmail({ to: email, name, bankAccountNumber, confirmUrl: buildVerifyEmailUrl(token) });
      } catch (error) {
        // The link already in the inbox must not die for a mail that never came.
        await putBack().catch((again) => logErrorCodes("Putting the earlier link back failed:", again));
        throw error;
      }
    });
  }

  return NextResponse.json({ ok: true, message: "รับคำขอแล้ว กรุณาเช็กอีเมลของคุณ" });
}
