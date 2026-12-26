import { NextResponse } from "next/server";
import { confirmRegistration } from "@/lib/emailVerification";
import { TAKEN_TEXT } from "@/lib/takenField";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MESSAGES = {
  invalid: "ลิงก์ไม่ถูกต้องหรือหมดอายุแล้ว",
  retry: "ระบบขัดข้อง ยังยืนยันไม่สำเร็จ กรุณากดยืนยันอีกครั้ง",
};

/**
 * Creates the account of the mailed link. A POST only: programs that scan mail
 * open links, and opening one must not use it up.
 */
export async function POST(req: Request) {
  const body = ((await req.json().catch(() => null)) ?? {}) as { token?: unknown };
  const result =
    typeof body.token === "string" && body.token
      ? await confirmRegistration(body.token)
      : ({ ok: false, reason: "invalid" } as const);

  if (result.ok) return NextResponse.json({ ok: true, message: "ยืนยันอีเมลแล้ว" });
  if (result.reason === "taken") {
    const { reason, field } = result;
    return NextResponse.json({ ok: false, reason, field, message: TAKEN_TEXT[field] }, { status: 400 });
  }
  const { reason } = result;
  return NextResponse.json({ ok: false, reason, message: MESSAGES[reason] }, { status: reason === "invalid" ? 400 : 500 });
}
