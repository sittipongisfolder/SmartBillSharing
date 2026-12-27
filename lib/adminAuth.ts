import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/authOptions";

export type AdminUser = { id: string; email: string | null; name: string | null };

/**
 * The signed-in admin, or the response to send instead. The role comes from
 * the session, which re-reads the account on every request
 * (lib/authOptions.ts), so a role taken away stops working at once.
 */
export async function requireAdmin(): Promise<AdminUser | NextResponse> {
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;
  if (!user?.id) return NextResponse.json({ ok: false, error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ ok: false, error: "สำหรับผู้ดูแลระบบเท่านั้น" }, { status: 403 });
  return { id: user.id, email: user.email ?? null, name: user.name ?? null };
}

export function isAdminUser(value: AdminUser | NextResponse): value is AdminUser {
  return !(value instanceof NextResponse);
}

export type SessionUser = { id: string; email: string | null; name: string | null };

export const ADMIN_NOT_A_USER = "บัญชีผู้ดูแลระบบใช้ส่วนนี้ไม่ได้";

/**
 * The signed-in User, or the response to send instead: no session is 401 and
 * an Admin is 403 (an Admin is a separate account and never also a User, see
 * docs/adr/0001-admin-is-a-separate-account.md). Every User API starts here.
 * The role is the fresh one the session carries (lib/authOptions.ts); a
 * missing or unknown role is a User.
 */
export async function requireUser(): Promise<SessionUser | NextResponse> {
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;
  if (!user?.id) return NextResponse.json({ ok: false, error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
  if (user.role === "admin") return NextResponse.json({ ok: false, error: ADMIN_NOT_A_USER }, { status: 403 });
  return { id: user.id, email: user.email ?? null, name: user.name ?? null };
}

export function isSessionUser(value: SessionUser | NextResponse): value is SessionUser {
  return !(value instanceof NextResponse);
}
