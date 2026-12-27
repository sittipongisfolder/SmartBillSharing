// What is left of a person whose data was erased (GLOSSARY.md: Deleted user;
// docs/adr/0002): their account row stays as a tombstone, `deletedAt` set, so
// the bills that point at it keep working. Every query for a person someone can
// find, add or notify asks for `deletedAt: null`, which also matches rows
// stored before the field existed.

import type mongoose from "mongoose";
import { generateToken } from "@/lib/tokens";

/** What a bill shows in place of an erased person's name. */
export const DELETED_USER_NAME = "ผู้ใช้ที่ถูกลบ";

/** Nobody can receive mail here (.invalid), and nobody may register here. */
export const DELETED_EMAIL_DOMAIN = "@deleted.invalid";

/**
 * The whole stored row of a deleted account. It replaces the old row rather
 * than changing it, so a field this list does not name is gone, also one that
 * only an older schema knew (`friends`, `friendRequests`).
 */
export function tombstoneOf(id: mongoose.Types.ObjectId, now: Date, createdAt?: Date | null) {
  return {
    name: DELETED_USER_NAME,
    email: `deleted-${id.toHexString()}${DELETED_EMAIL_DOMAIN}`,
    // Not a bcrypt hash, so no password matches it.
    password: `deleted:${generateToken(32)}`,
    bank: "",
    bankAccountNumber: "",
    lineNotifyEnabled: false,
    role: "user" as const,
    resetPasswordToken: null,
    resetPasswordExpiresAt: null,
    passwordChangedAt: null,
    passwordChangeKeyHash: null,
    disabledAt: now,
    sessionsRevokedAt: now,
    deletedAt: now,
    ...(createdAt ? { createdAt } : {}),
    updatedAt: now,
  };
}
