import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import bcrypt from "bcryptjs";
import { isKnownBank, normalizeBankName } from "@/lib/banks";
import { RATE_LIMITS, clientIp, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { BCRYPT_COST, PASSWORD_RULE_TEXT, isAcceptablePassword } from "@/lib/validation";
import { recordAudit } from "@/lib/audit";
import { DELETED_EMAIL_DOMAIN } from "@/lib/deletedUser";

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
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith(DELETED_EMAIL_DOMAIN)) {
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

    // ✅ กัน email ซ้ำ
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return NextResponse.json({ error: "อีเมลนี้ถูกใช้งานแล้ว" }, { status: 400 });
    }

    // ✅ กัน username ซ้ำ
    const existingUsername = await User.findOne({ name: username });
    if (existingUsername) {
      return NextResponse.json({ error: "ชื่อผู้ใช้นี้ถูกใช้งานแล้ว" }, { status: 400 });
    }

    // ✅ กันเลขบัญชีซ้ำ
    const existingBankAccount = await User.findOne({ bankAccountNumber });
    if (existingBankAccount) {
      return NextResponse.json({ error: "เลขบัญชีธนาคารนี้ถูกใช้งานแล้ว" }, { status: 400 });
    }

    // ✅ กัน promptPayPhone ซ้ำเฉพาะกรณีที่มีการกรอก
    if (promptPayPhone) {
      const existingPromptPay = await User.findOne({ promptPayPhone });
      if (existingPromptPay) {
        return NextResponse.json({ error: "PromptPay เบอร์นี้ถูกใช้งานแล้ว" }, { status: 400 });
      }
    }

    const hashedPassword = await bcrypt.hash(password, BCRYPT_COST);

    const newUserData: {
      name: string;
      email: string;
      password: string;
      bank: string;
      bankAccountNumber: string;
      role: "user";
      promptPayPhone?: string;
    } = {
      name: username,
      email,
      password: hashedPassword,
      bank,
      bankAccountNumber,
      role: "user",
    };

    if (promptPayPhone) {
      newUserData.promptPayPhone = promptPayPhone;
    }

    const created = await User.create(newUserData);
    await recordAudit({
      actor: { kind: "user", id: String(created._id), email },
      action: "USER_REGISTERED",
      targetType: "user",
      targetId: String(created._id),
    });

    return NextResponse.json({ message: "สมัครสมาชิกสำเร็จ" }, { status: 201 });
  } catch (error) {
    console.error("❌ Error occurred:", error);

    // แปลง duplicate key จาก MongoDB ให้เป็นข้อความที่ผู้ใช้เข้าใจง่าย
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: number }).code === 11000
    ) {
      const keyPattern =
        "keyPattern" in error && typeof (error as { keyPattern?: unknown }).keyPattern === "object"
          ? ((error as { keyPattern?: Record<string, 1> }).keyPattern ?? {})
          : {};
      const keyValue =
        "keyValue" in error && typeof (error as { keyValue?: unknown }).keyValue === "object"
          ? ((error as { keyValue?: Record<string, unknown> }).keyValue ?? {})
          : {};
      const errorMessage =
        "message" in error && typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : "";

      const duplicatedField =
        Object.keys(keyPattern)[0] ||
        Object.keys(keyValue)[0] ||
        (/(email|name|username|bankAccountNumber|promptPayPhone)/i.exec(errorMessage)?.[1] ?? "");

      if (duplicatedField === "email") {
        return NextResponse.json({ error: "อีเมลนี้ถูกใช้งานแล้ว" }, { status: 400 });
      }

      if (duplicatedField === "name" || duplicatedField === "username") {
        return NextResponse.json({ error: "ชื่อผู้ใช้นี้ถูกใช้งานแล้ว" }, { status: 400 });
      }

      if (duplicatedField === "promptPayPhone") {
        return NextResponse.json({ error: "PromptPay เบอร์นี้ถูกใช้งานแล้ว" }, { status: 400 });
      }

      if (duplicatedField === "bankAccountNumber") {
        return NextResponse.json({ error: "เลขบัญชีธนาคารนี้ถูกใช้งานแล้ว" }, { status: 400 });
      }

      return NextResponse.json({ error: "ข้อมูลนี้ถูกใช้งานแล้ว" }, { status: 400 });
    }

    return NextResponse.json({ error: "สมัครสมาชิกไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
