import bcrypt from "bcryptjs";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import { RATE_LIMITS, consumeRateLimit, minutesText } from "@/lib/rateLimit";

export type CurrentPasswordCheck =
  | { ok: true; userId: string; email: string }
  | { ok: false; status: number; message: string };

/**
 * Checks the password a signed-in person typed before a sensitive action
 * (changing the password, signing out other devices). Every such check shares
 * one limit per account, so a stolen session cannot guess more by switching
 * between the actions.
 */
export async function verifyCurrentPassword(userId: string, typed: unknown): Promise<CurrentPasswordCheck> {
  const limit = await consumeRateLimit(`password-check:${userId}`, RATE_LIMITS.changePasswordPerUser);
  if (!limit.allowed) {
    return { ok: false, status: 429, message: `ลองหลายครั้งเกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}` };
  }
  // Used exactly as typed: trimming would change what the person has to type.
  const password = typeof typed === "string" ? typed : "";
  if (!password) return { ok: false, status: 400, message: "กรุณากรอกรหัสผ่านปัจจุบัน" };

  await connectMongoDB();
  const user = await User.findById(userId).select("password email");
  if (!user) return { ok: false, status: 404, message: "ไม่พบบัญชีผู้ใช้" };

  const stored = user.password;
  const matched = typeof stored === "string" && stored.length > 0 && (await bcrypt.compare(password, stored));
  if (!matched) return { ok: false, status: 400, message: "รหัสผ่านปัจจุบันไม่ถูกต้อง" };
  return { ok: true, userId: String(user._id), email: user.email };
}
