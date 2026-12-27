import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import bcrypt from 'bcryptjs';
import { authOptions } from '@/lib/authOptions';
import User from '@/models/user';
import { generateToken, hashToken } from '@/lib/tokens';
import { verifyCurrentPassword } from '@/lib/currentPassword';
import { BCRYPT_COST, PASSWORD_RULE_TEXT, isAcceptablePassword } from '@/lib/validation';
import { recordAudit } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Body = {
  currentPassword?: unknown;
  newPassword?: unknown;
};

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as { id?: string } | undefined;
    if (!sessionUser?.id) {
      return NextResponse.json({ ok: false, message: 'กรุณาเข้าสู่ระบบ' }, { status: 401 });
    }

    // A password is used exactly as typed: trimming it here would change what
    // the person has to type at the login page.
    const body = ((await req.json().catch(() => null)) ?? {}) as Body;
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!newPassword) {
      return NextResponse.json({ ok: false, message: 'กรุณากรอกรหัสผ่านใหม่' }, { status: 400 });
    }
    if (!isAcceptablePassword(newPassword)) {
      return NextResponse.json({ ok: false, message: PASSWORD_RULE_TEXT }, { status: 400 });
    }

    const check = await verifyCurrentPassword(sessionUser.id, body.currentPassword);
    if (!check.ok) return NextResponse.json({ ok: false, message: check.message }, { status: check.status });

    const newHash = await bcrypt.hash(newPassword, BCRYPT_COST);

    // Every other signed-in session ends. This tab keeps its own by sending
    // back the one-time key below (lib/authOptions.ts, settings page).
    const keepSessionKey = generateToken(24);
    await User.updateOne(
      { _id: check.userId, deletedAt: null },
      { $set: { password: newHash, passwordChangedAt: new Date(), passwordChangeKeyHash: hashToken(keepSessionKey) } },
    );

    await recordAudit({
      actor: { kind: 'user', id: check.userId, email: check.email },
      action: 'PASSWORD_CHANGED',
      targetType: 'user',
      targetId: check.userId,
    });

    return NextResponse.json({ ok: true, message: 'เปลี่ยนรหัสผ่านสำเร็จ', keepSessionKey }, { status: 200 });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ ok: false, message: 'เกิดข้อผิดพลาด กรุณาลองอีกครั้ง' }, { status: 500 });
  }
}
