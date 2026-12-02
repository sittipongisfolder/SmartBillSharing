import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import bcrypt from 'bcryptjs';
import { authOptions } from '@/lib/authOptions';
import { connectMongoDB } from '@/lib/mongodb';
import User from '@/models/user';
import { generateToken, hashToken } from '@/lib/tokens';
import { RATE_LIMITS, consumeRateLimit, minutesText } from '@/lib/rateLimit';
import { BCRYPT_COST, PASSWORD_RULE_TEXT, isAcceptablePassword } from '@/lib/validation';
import { recordAudit } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Body = {
  currentPassword?: string;
  newPassword?: string;
};

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 });
    }

    const limit = await consumeRateLimit(
      `change-password:${session.user.email}`,
      RATE_LIMITS.changePasswordPerUser,
    );
    if (!limit.allowed) {
      return NextResponse.json(
        { ok: false, message: `ลองหลายครั้งเกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}` },
        { status: 429 },
      );
    }

    // A password is used exactly as typed: trimming it here would change what
    // the person has to type at the login page.
    const body = ((await req.json().catch(() => null)) ?? {}) as Body;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword || !newPassword) {
      return NextResponse.json({ ok: false, message: 'กรุณากรอกข้อมูลให้ครบ' }, { status: 400 });
    }
    if (!isAcceptablePassword(newPassword)) {
      return NextResponse.json({ ok: false, message: PASSWORD_RULE_TEXT }, { status: 400 });
    }

    await connectMongoDB();

    // เผื่อคุณปรับ password ให้ select:false ในอนาคต ก็ยังใช้ได้
    const user = await User.findOne({ email: session.user.email }).select('+password');
    if (!user) {
      return NextResponse.json({ ok: false, message: 'ไม่พบบัญชีผู้ใช้' }, { status: 404 });
    }

    const stored = user.password;
    if (typeof stored !== 'string' || stored.length === 0) {
      return NextResponse.json({ ok: false, message: 'ข้อมูลรหัสผ่านไม่ถูกต้อง' }, { status: 500 });
    }

    // Hashed passwords only, as the login does. (A password stored as plain
    // text could never sign in, so nobody reaches this page with one.)
    const matched = await bcrypt.compare(currentPassword, stored);

    if (!matched) {
      return NextResponse.json({ ok: false, message: 'รหัสผ่านเดิมไม่ถูกต้อง' }, { status: 400 });
    }

    const newHash = await bcrypt.hash(newPassword, BCRYPT_COST);

    // Every other signed-in session ends. This tab keeps its own by sending
    // back the one-time key below (lib/authOptions.ts, settings page).
    const keepSessionKey = generateToken(24);
    await User.updateOne(
      { _id: user._id },
      { $set: { password: newHash, passwordChangedAt: new Date(), passwordChangeKeyHash: hashToken(keepSessionKey) } },
    );

    await recordAudit({
      actor: { kind: 'user', id: String(user._id), email: user.email },
      action: 'PASSWORD_CHANGED',
      targetType: 'user',
      targetId: String(user._id),
    });

    return NextResponse.json({ ok: true, message: 'เปลี่ยนรหัสผ่านสำเร็จ', keepSessionKey }, { status: 200 });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ ok: false, message: 'Server error' }, { status: 500 });
  }
}
