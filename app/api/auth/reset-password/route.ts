import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { connectMongoDB } from '@/lib/mongodb';
import { hashPasswordResetToken } from '@/lib/passwordReset';
import { RATE_LIMITS, clientIp, consumeRateLimit, minutesText } from '@/lib/rateLimit';
import { BCRYPT_COST, PASSWORD_RULE_TEXT, isAcceptablePassword } from '@/lib/validation';
import User from '@/models/user';
import { recordAudit } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ResetPasswordBody = {
  token?: string;
  password?: string;
};

export async function POST(req: Request) {
  try {
    const limit = await consumeRateLimit(`reset-password:${clientIp(req.headers)}`, RATE_LIMITS.resetPasswordPerIp);
    if (!limit.allowed) {
      return NextResponse.json(
        { ok: false, message: `ลองหลายครั้งเกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}` },
        { status: 429 },
      );
    }

    const body = ((await req.json().catch(() => null)) ?? {}) as ResetPasswordBody;
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!token || !password) {
      return NextResponse.json(
        { ok: false, message: 'ข้อมูลไม่ครบถ้วน' },
        { status: 400 },
      );
    }

    if (!isAcceptablePassword(password)) {
      return NextResponse.json({ ok: false, message: PASSWORD_RULE_TEXT }, { status: 400 });
    }

    await connectMongoDB();

    const hashedToken = hashPasswordResetToken(token);
    const user = await User.findOne({
      resetPasswordToken: hashedToken,
      resetPasswordExpiresAt: { $gt: new Date() },
      deletedAt: null,
    }).select('_id');

    if (!user) {
      return NextResponse.json(
        { ok: false, message: 'ลิงก์รีเซ็ตรหัสผ่านไม่ถูกต้องหรือหมดอายุแล้ว' },
        { status: 400 },
      );
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

    await User.updateOne(
      { _id: user._id, deletedAt: null },
      {
        $set: {
          password: passwordHash,
          // Whoever may have been signed in with the old password is signed out.
          passwordChangedAt: new Date(),
          passwordChangeKeyHash: null,
          resetPasswordToken: null,
          resetPasswordExpiresAt: null,
        },
      },
    );

    await recordAudit({
      actor: { kind: 'user', id: String(user._id) },
      action: 'PASSWORD_RESET',
      targetType: 'user',
      targetId: String(user._id),
    });

    return NextResponse.json({ ok: true, message: 'ตั้งรหัสผ่านใหม่สำเร็จ' });
  } catch (error) {
    console.error('Reset password error:', error);
    return NextResponse.json(
      { ok: false, message: 'Server error' },
      { status: 500 },
    );
  }
}