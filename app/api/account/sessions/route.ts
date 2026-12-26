import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/authOptions';
import User from '@/models/user';
import { recordAudit } from '@/lib/audit';
import { generateToken, hashToken } from '@/lib/tokens';
import { verifyCurrentPassword } from '@/lib/currentPassword';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Signs the account out on every other device. This tab keeps its session by
 * sending back the one-time key in the answer (lib/authOptions.ts).
 *
 * The current password is asked for, as for a password change: otherwise a
 * stolen session could keep itself and sign the owner out.
 */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  const sessionUser = session?.user as { id?: string; email?: string | null } | undefined;
  if (!sessionUser?.id) return NextResponse.json({ ok: false, message: 'กรุณาเข้าสู่ระบบ' }, { status: 401 });

  const body = ((await req.json().catch(() => null)) ?? {}) as { currentPassword?: unknown };
  const check = await verifyCurrentPassword(sessionUser.id, body.currentPassword);
  if (!check.ok) return NextResponse.json({ ok: false, message: check.message }, { status: check.status });

  const keepSessionKey = generateToken(24);
  await User.updateOne(
    { _id: check.userId, deletedAt: null },
    { $set: { sessionsRevokedAt: new Date(), passwordChangeKeyHash: hashToken(keepSessionKey) } },
  );
  await recordAudit({
    actor: { kind: 'user', id: check.userId, email: check.email },
    action: 'SESSIONS_REVOKED',
    targetType: 'user',
    targetId: check.userId,
  });

  return NextResponse.json({ ok: true, keepSessionKey });
}
