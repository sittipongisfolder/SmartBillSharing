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
import { logErrorCodes } from "@/lib/errorCodes";
import { buildVerifyEmailUrl, savePendingRegistration, takeAddressBudget } from "@/lib/emailVerification";
import { isEmailConfigured, sendAddressAlreadyRegisteredEmail, sendRegistrationConfirmEmail } from "@/lib/mailer";
import { TAKEN_TEXT, takenField } from "@/lib/takenField";
import User from "@/models/user";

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

// The mail is sent beside the answer, within this limit. A mail server that is
// slow at every step can still pass it (the waits are in lib/mailer.ts).
export const maxDuration = 60;

/**
 * Stores the form as a pending registration and mails a link; the account is
 * created when the link's button is pressed (app/api/auth/verify-email). An
 * address that has an account, whatever its state, gets a notice instead and
 * nothing is stored. The answer is the same, after the same database calls, so
 * registering cannot be used to find out who has an account (docs/adr/0003).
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

    // Without the email. A refusal here must be the same for every address, and
    // so must its absence: were the address looked at first, a username known to
    // be taken would show which addresses have an account.
    const taken = await takenField({ name: username, bankAccountNumber, promptPayPhone });
    if (taken) return NextResponse.json({ error: TAKEN_TEXT[taken] }, { status: 400 });

    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    const hasAccount = Boolean(await User.exists({ email }));
    const token = await savePendingRegistration(
      { name: username, email, passwordHash, bank, bankAccountNumber, ...(promptPayPhone ? { promptPayPhone } : {}) },
      { hasAccount },
    );

    // The budget is taken here too, so a limit does not show in the time. Past
    // it nothing is mailed. A send that fails is only logged and the row stays:
    // "send again" mails a new link.
    afterResponse("The mail about a registration", async () => {
      if (!(await takeAddressBudget(email)).allowed) return;
      if (token === null) await sendAddressAlreadyRegisteredEmail({ to: email });
      else await sendRegistrationConfirmEmail({ to: email, name: username, bankAccountNumber, confirmUrl: buildVerifyEmailUrl(token) });
    });

    return NextResponse.json({ ok: true, message: "ตรวจอีเมลของคุณเพื่อยืนยันการสมัคร" }, { status: 202 });
  } catch (error) {
    logErrorCodes("Registering failed:", error);
    return NextResponse.json({ error: "สมัครสมาชิกไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
