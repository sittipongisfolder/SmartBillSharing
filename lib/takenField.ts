// What two accounts cannot share, checked when a person registers and again
// when they confirm the address, as another account may have it by then. The
// email is checked at the confirmation only: registering must not say that an
// address has an account.
// Only email and promptPayPhone have a unique index. For name and
// bankAccountNumber this check is all there is, as it always was: two people who
// confirm at the same moment can both take the same one.

import { isDuplicateKeyError } from "@/lib/validation";
import User from "@/models/user";

export type TakenField = "email" | "name" | "bankAccountNumber" | "promptPayPhone";

export const TAKEN_TEXT: Record<TakenField, string> = {
  email: "อีเมลนี้ถูกใช้งานแล้ว",
  name: "ชื่อผู้ใช้นี้ถูกใช้งานแล้ว",
  bankAccountNumber: "เลขบัญชีธนาคารนี้ถูกใช้งานแล้ว",
  promptPayPhone: "PromptPay เบอร์นี้ถูกใช้งานแล้ว",
};

const FIELDS = Object.keys(TAKEN_TEXT) as TakenField[];

/** The first of these values that an account already has; null when all are free. */
export async function takenField(form: Partial<Record<TakenField, string>>): Promise<TakenField | null> {
  for (const field of FIELDS) {
    if (form[field] && (await User.exists({ [field]: form[field] }))) return field;
  }
  return null;
}

/** The field a unique index refused; null when the error is something else. */
export function takenFieldOf(error: unknown): TakenField | null {
  if (!isDuplicateKeyError(error)) return null;
  const { keyPattern } = error as { keyPattern?: Record<string, unknown> };
  return FIELDS.find((field) => keyPattern && field in keyPattern) ?? null;
}
