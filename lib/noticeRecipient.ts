// lib/noticeRecipient.ts
import mongoose from "mongoose";
import { FINDABLE_FIELDS, isFindable } from "@/lib/findableUser";
import User from "@/models/user";

/**
 * Whether a notice (in-app or LINE) may be sent to this account. An Admin is
 * never a recipient (docs/adr/0001-admin-is-a-separate-account.md), and neither
 * is a deleted user. A missing
 * or unknown role counts as User, and so does an id with no account row, as
 * before. Nothing is written: an Admin's LINE link and notification settings
 * stay as they are. Callers connect to the database first.
 */
export async function canReceiveNotices(userId: mongoose.Types.ObjectId | string): Promise<boolean> {
  const u = await User.findById(userId).select(FINDABLE_FIELDS).lean<{ role?: string; deletedAt?: Date | null } | null>();
  return isFindable(u);
}
