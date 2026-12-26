import { NextResponse } from 'next/server';
import { connectMongoDB } from '@/lib/mongodb';
import { buildPasswordResetUrl, createPasswordResetToken } from '@/lib/passwordReset';
import { sendPasswordResetEmail } from '@/lib/mailer';
import User from '@/models/user';
import { RATE_LIMITS, clientIp, consumeRateLimit } from '@/lib/rateLimit';
import { recordAudit } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ForgotPasswordBody = {
  email?: string;
};

const GENERIC_RESPONSE = {
  ok: true,
  message: 'หากอีเมลนี้มีอยู่ในระบบ เราได้ส่งลิงก์รีเซ็ตรหัสผ่านให้แล้ว',
};

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export async function POST(req: Request) {
  try {
    const body = ((await req.json().catch(() => null)) ?? {}) as ForgotPasswordBody;
    const email = normalizeEmail(typeof body.email === 'string' ? body.email : '');

    if (!email) {
      return NextResponse.json(
        { ok: false, message: 'กรุณากรอกอีเมล' },
        { status: 400 },
      );
    }

    // A few mails per address and per caller. Past the limit the answer stays
    // the same as always, so it tells nothing about whether an account exists,
    // and nobody's inbox can be flooded from this form.
    const byIp = await consumeRateLimit(`forgot:ip:${clientIp(req.headers)}`, RATE_LIMITS.forgotPasswordPerIp);
    const byEmail = await consumeRateLimit(`forgot:email:${email}`, RATE_LIMITS.forgotPasswordPerEmail);
    if (!byIp.allowed || !byEmail.allowed) {
      return NextResponse.json(GENERIC_RESPONSE);
    }

    await connectMongoDB();

    const user = await User.findOne({ email, deletedAt: null }).select('_id email name');
    if (!user) {
      return NextResponse.json(GENERIC_RESPONSE);
    }

    const { rawToken, hashedToken, expiresAt } = createPasswordResetToken();
    await User.updateOne(
      { _id: user._id, deletedAt: null },
      {
        $set: {
          resetPasswordToken: hashedToken,
          resetPasswordExpiresAt: expiresAt,
        },
      },
    );

    const resetUrl = buildPasswordResetUrl(rawToken);
    await recordAudit({
      actor: { kind: 'system' },
      action: 'PASSWORD_RESET_REQUESTED',
      targetType: 'user',
      targetId: String(user._id),
    });

    try {
      await sendPasswordResetEmail({
        to: user.email,
        name: user.name,
        resetUrl,
      });
    } catch (error) {
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            resetPasswordToken: null,
            resetPasswordExpiresAt: null,
          },
        },
      );

      // Logged for the operator. The page gets the usual answer: an error
      // here would show that the address has an account.
      console.error('Failed to send password reset email:', error);
      return NextResponse.json(GENERIC_RESPONSE);
    }

    return NextResponse.json(GENERIC_RESPONSE);
  } catch (error) {
    console.error('Forgot password error:', error);
    return NextResponse.json(
      { ok: false, message: 'Server error' },
      { status: 500 },
    );
  }
}