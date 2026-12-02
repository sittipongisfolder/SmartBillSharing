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
