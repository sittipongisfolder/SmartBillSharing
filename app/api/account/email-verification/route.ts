import { NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { buildVerifyEmailUrl, saveAddressConfirmation, takeMailBudget } from "@/lib/emailVerification";
import { logErrorCodes } from "@/lib/errorCodes";
import { isEmailConfigured, sendEmailConfirmEmail } from "@/lib/mailer";
import { connectMongoDB } from "@/lib/mongodb";
import { RATE_LIMITS, minutesText } from "@/lib/rateLimit";
import User from "@/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The answer waits for the mail server (the waits are in lib/mailer.ts).
export const maxDuration = 60;

const refuse = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status });

/**
 * Mails the owner of an account from before a link that marks its address as
 * verified. Only the owner sees the answer, so unlike register and send-again it
 * says what happened, a failed mail included.
 */
export async function POST() {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;

    await connectMongoDB();
    const user = await User.findOne({ _id: sessionUser.id, deletedAt: null }).select("email emailVerifiedAt");
    if (!user) return refuse(404, "ไม่พบบัญชีผู้ใช้");
    if (user.emailVerifiedAt) return NextResponse.json({ ok: true, emailVerified: true, message: "อีเมลนี้ยืนยันแล้ว" });

    if (process.env.NODE_ENV === "production" && !isEmailConfigured()) {
      console.error("Verifying an address refused: SMTP is not configured.");
      return refuse(503, "ระบบอีเมลยังไม่พร้อม กรุณาลองใหม่ภายหลัง");
    }

    const budget = await takeMailBudget(`verification-mail:user:${user._id}`, RATE_LIMITS.accountVerificationPerUser);
    if (!budget.allowed) {
      return budget.by === "day"
        ? refuse(503, "วันนี้ระบบส่งอีเมลครบจำนวนแล้ว กรุณาลองใหม่พรุ่งนี้")
        : refuse(429, `ขอลิงก์บ่อยเกินไป กรุณาลองใหม่ในอีก ${minutesText(budget.retryAfterSeconds)}`);
    }

    const { token, putBack } = await saveAddressConfirmation(user._id, user.email);
    try {
      await sendEmailConfirmEmail({ to: user.email, confirmUrl: buildVerifyEmailUrl(token, "confirm") });
    } catch (error) {
      logErrorCodes("The mail to verify an address failed:", error);
      const restored = await putBack().catch((again) => {
        logErrorCodes("Putting the earlier link back failed:", again);
        return false;
      });
      // "If": the earlier link may be one whose mail failed too.
      const earlier = restored ? " ถ้าเคยได้รับลิงก์ก่อนหน้านี้ ลิงก์นั้นยังใช้ได้" : "";
      return refuse(502, `ส่งอีเมลไม่สำเร็จ กรุณาลองอีกครั้ง${earlier}`);
    }
    return NextResponse.json({ ok: true, emailVerified: false, message: "ส่งลิงก์ยืนยันแล้ว" });
  } catch (error) {
    logErrorCodes("Asking to verify an address failed:", error);
    return refuse(500, "ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง");
  }
}
