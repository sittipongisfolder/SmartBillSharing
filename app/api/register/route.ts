import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import bcrypt from "bcryptjs";
import { isKnownBank, normalizeBankName } from "@/lib/banks";
import { RATE_LIMITS, clientIp, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { BCRYPT_COST, PASSWORD_RULE_TEXT, isAcceptablePassword } from "@/lib/validation";
import { DELETED_EMAIL_DOMAIN } from "@/lib/deletedUser";
import { afterResponse } from "@/lib/afterResponse";
import { isEmailAddress } from "@/lib/emailAddress";
import { buildVerifyEmailUrl, savePendingRegistration } from "@/lib/emailVerification";
import { isEmailConfigured, sendRegistrationConfirmEmail } from "@/lib/mailer";
import { TAKEN_TEXT, takenField } from "@/lib/takenField";

type RegisterBody = {
  username?: unknown;
  email?: unknown;
  password?: unknown;
  bank?: unknown;
  bankAccountNumber?: unknown;
  promptPayPhone?: unknown;
};

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function normalizePhone(v: string): string {
  // เอาเฉพาะตัวเลข
  return v.replace(/\D/g, "");
}

function normalizeDigits(v: string): string {
  return v.replace(/\D/g, "");
}

function isThaiPhone10Digits(v: string): boolean {
  // 10 หลัก และขึ้นต้นด้วย 0 (เช่น 08x, 09x, 06x)
  return /^0\d{9}$/.test(v);
}

// The mail is sent after the answer, within this limit. A mail server that is
// slow at every step can still pass it (the waits are in lib/mailer.ts).
export const maxDuration = 60;

/**
 * Stores the form as a pending registration and mails a link. The account is
 * created when the link's button is pressed (app/api/auth/verify-email).
 */
export async function POST(request: NextRequest) {
  try {
    const body = ((await request.json().catch(() => null)) ?? {}) as RegisterBody;

    const username = isNonEmptyString(body.username) ? body.username.trim().slice(0, 60) : "";
    const email = isNonEmptyString(body.email) ? body.email.trim().toLowerCase().slice(0, 254) : "";
    const password = isNonEmptyString(body.password) ? body.password : "";
    // Stored under the bank's one spelling, whatever the page sent.
    const bank = isNonEmptyString(body.bank) ? normalizeBankName(body.bank) : "";
    const bankAccountRaw = isNonEmptyString(body.bankAccountNumber) ? body.bankAccountNumber : "";
    const bankAccountNumber = normalizeDigits(bankAccountRaw.trim());
    const promptPayPhoneRaw = isNonEmptyString(body.promptPayPhone) ? body.promptPayPhone : "";

    // ✅ บังคับเฉพาะข้อมูลหลัก (PromptPay ไม่บังคับ)
    if (!username || !email || !password || !bank || !bankAccountNumber) {
      return NextResponse.json({ error: "กรุณากรอกข้อมูลให้ครบถ้วน" }, { status: 400 });
    }

    if (!isKnownBank(bank)) {
      return NextResponse.json({ error: "กรุณาเลือกธนาคารจากรายการ" }, { status: 400 });
    }

    // The addresses of deleted accounts are made of their ids: one that is taken
    // would block that account's deletion.
    if (!isEmailAddress(email) || email.endsWith(DELETED_EMAIL_DOMAIN)) {
      return NextResponse.json({ error: "รูปแบบอีเมลไม่ถูกต้อง" }, { status: 400 });
    }

    if (!isAcceptablePassword(password)) {
      return NextResponse.json({ error: PASSWORD_RULE_TEXT }, { status: 400 });
    }

    // ✅ validate เลขบัญชี 10-12 หลัก
    if (!/^\d{10,12}$/.test(bankAccountNumber)) {
      return NextResponse.json({ error: "กรุณากรอกหมายเลขบัญชีธนาคารให้ถูกต้อง (10-12 หลัก)" }, { status: 400 });
    }

    // ✅ validate PromptPay เฉพาะกรณีที่กรอก
    const promptPayPhone = normalizePhone(promptPayPhoneRaw);
    if (promptPayPhone && !isThaiPhone10Digits(promptPayPhone)) {
      return NextResponse.json({ error: "กรุณากรอกเบอร์ PromptPay ให้ถูกต้อง (10 หลัก เช่น 08xxxxxxxx)" }, { status: 400 });
    }

    // Nobody could ever confirm: refused before anything is stored, the counter
    // below included. Outside production the link is printed in the server log.
    if (process.env.NODE_ENV === "production" && !isEmailConfigured()) {
      console.error("Registration refused: SMTP is not configured.");
      return NextResponse.json({ error: "ระบบอีเมลยังไม่พร้อม จึงยังสมัครสมาชิกไม่ได้ กรุณาลองใหม่ภายหลัง" }, { status: 503 });
    }

    // Counted only once the form is complete and valid: a typing mistake caught
    // above costs nothing, and people behind one campus network share an address.
    const limit = await consumeRateLimit(`register:${clientIp(request.headers)}`, RATE_LIMITS.registerPerIp);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `สมัครสมาชิกถี่เกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}` },
        { status: 429 },
      );
    }

    await connectMongoDB();

    const taken = await takenField({ email, name: username, bankAccountNumber, promptPayPhone });
    if (taken) return NextResponse.json({ error: TAKEN_TEXT[taken] }, { status: 400 });

    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    const token = await savePendingRegistration({
      name: username,
      email,
      passwordHash,
      bank,
      bankAccountNumber,
      ...(promptPayPhone ? { promptPayPhone } : {}),
    });

    // A send that fails is only logged and the row stays: the answer must not
    // depend on the mail, and "send again" sends a new link. No token: a limit
    // stopped the mail. The form is stored, and the answer must not show it.
    if (token) {
      afterResponse("The registration mail", () =>
        sendRegistrationConfirmEmail({ to: email, name: username, bankAccountNumber, confirmUrl: buildVerifyEmailUrl(token) }),
      );
    }

    return NextResponse.json({ ok: true, message: "ตรวจอีเมลของคุณเพื่อยืนยันการสมัคร" }, { status: 202 });
  } catch (error) {
    console.error("❌ Error occurred:", error);
    return NextResponse.json({ error: "สมัครสมาชิกไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
