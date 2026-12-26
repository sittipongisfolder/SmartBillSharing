// The lock and the two checks shared by the admin actions that must not touch
// the last active admin: set-role, suspend, delete and the data export (which
// takes the lock for its refusals only, as it removes no admin).
//
// All three actions that can remove an active admin run under one lock, and
// read the account again inside it: the count and the write cannot interleave
// with another admin's request. A delete can outlast the lock, so it checks
// again before the account goes (DELETE in app/api/admin/users/[userId]).
// requireAdmin() decided before the wait for the lock, so the acting admin is
// read again inside it, after the last-admin check (that refusal comes first).

import { NextResponse } from "next/server";
import mongoose from "mongoose";
import User from "@/models/user";
import { AdminGuardBusyError, withAdminGuard } from "@/lib/adminGuard";

export type GuardedAccount = { name: string; email: string; role?: string; disabledAt?: Date | null; deletedAt?: Date | null };

/** Why an admin action is refused; `refusal` makes the answer of it. */
export type Refused = { status: number; error: string };

/** The answer of an admin route that refuses. */
export const refusal = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status });

/** The answer to any admin action on an account that was deleted. */
export const ALREADY_DELETED = "บัญชีนี้ถูกลบแล้ว";
export const deletedRefusal = () => refusal(409, ALREADY_DELETED);

export const BUSY = "ระบบกำลังประมวลผลคำสั่งอื่นอยู่ กรุณาลองอีกครั้ง";

/**
 * Runs `run` under the last-admin lock, with the account as it is stored at
 * that moment. A deleted account is refused, unless `deletedToo`. `held` says
 * whether the lock is still this request's (lib/adminGuard.ts).
 */
export async function withGuardedAccount<T>(
  userId: string,
  run: (fresh: GuardedAccount, held: () => Promise<boolean>) => Promise<T>,
  { deletedToo = false } = {},
): Promise<T | NextResponse> {
  try {
    return await withAdminGuard(async (held) => {
      const fresh = await User.findById(userId).select("name email role disabledAt deletedAt").lean<GuardedAccount | null>();
      if (!fresh) return refusal(404, "ไม่พบผู้ใช้นี้");
      if (fresh.deletedAt && !deletedToo) return deletedRefusal();
      return run(fresh, held);
    });
  } catch (error) {
    if (error instanceof AdminGuardBusyError) return refusal(503, BUSY);
    throw error;
  }
}

/** The refusal when `account` is an admin and no other admin is active. */
export async function lastAdminRefused(userId: string, account: GuardedAccount): Promise<Refused | null> {
  if (account.role !== "admin") return null;
  const others = await User.countDocuments({ role: "admin", disabledAt: null, _id: { $ne: new mongoose.Types.ObjectId(userId) } });
  return others === 0 ? { status: 409, error: "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน" } : null;
}

/** The refusal when the acting admin is no longer an active admin. */
export async function actorRefused(adminId: string): Promise<Refused | null> {
  const acting = await User.findById(adminId).select("role disabledAt").lean<GuardedAccount | null>();
  if (!acting || acting.role !== "admin" || acting.disabledAt) return { status: 403, error: "สำหรับผู้ดูแลระบบเท่านั้น" };
  return null;
}
