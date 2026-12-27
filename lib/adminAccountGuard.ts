// The lock and the two checks shared by the admin actions that must not touch
// the last active admin: set-role, suspend and the data export (which takes
// the lock for its refusals only, as it removes no admin).
//
// Both actions that can remove an active admin run under one lock, and read
// the account again inside it: the count and the write cannot interleave with
// another admin's request. (Nothing else removes an admin: no account delete.)
// requireAdmin() decided before the wait for the lock, so the acting admin is
// read again inside it, after the last-admin check (that refusal comes first).

import { NextResponse } from "next/server";
import mongoose from "mongoose";
import User from "@/models/user";
import { AdminGuardBusyError, withAdminGuard } from "@/lib/adminGuard";

export type GuardedAccount = { name: string; email: string; role?: string; disabledAt?: Date | null };

/** The answer of an admin route that refuses. */
export const refusal = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status });

/** Runs `run` under the last-admin lock, with the account as it is stored at that moment. */
export async function withGuardedAccount<T>(
  userId: string,
  run: (fresh: GuardedAccount) => Promise<T>,
): Promise<T | NextResponse> {
  try {
    return await withAdminGuard(async () => {
      const fresh = await User.findById(userId).select("name email role disabledAt").lean<GuardedAccount | null>();
      if (!fresh) return refusal(404, "ไม่พบผู้ใช้นี้");
      return run(fresh);
    });
  } catch (error) {
    if (error instanceof AdminGuardBusyError) return refusal(503, "ระบบกำลังประมวลผลคำสั่งอื่นอยู่ กรุณาลองอีกครั้ง");
    throw error;
  }
}

/** The refusal when `account` is an admin and no other admin is active. */
export async function lastAdminRefused(userId: string, account: GuardedAccount): Promise<NextResponse | null> {
  if (account.role !== "admin") return null;
  const others = await User.countDocuments({ role: "admin", disabledAt: null, _id: { $ne: new mongoose.Types.ObjectId(userId) } });
  return others === 0 ? refusal(409, "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน") : null;
}

/** The refusal when the acting admin is no longer an active admin. */
export async function actorRefused(adminId: string): Promise<NextResponse | null> {
  const acting = await User.findById(adminId).select("role disabledAt").lean<GuardedAccount | null>();
  if (!acting || acting.role !== "admin" || acting.disabledAt) return refusal(403, "สำหรับผู้ดูแลระบบเท่านั้น");
  return null;
}
