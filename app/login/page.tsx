'use client';

import { Suspense, useState, type FormEvent } from 'react';
import { signIn } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import AuthFrame from '@/app/components/AuthFrame';
import { PasswordField, TextField } from '@/components/ui/Bits';

/** The error names the sign-in route gives (lib/authOptions.ts). */
const TOO_MANY_LOGIN_ATTEMPTS = 'TooManyAttempts';
const ACCOUNT_SUSPENDED = 'AccountSuspended';

function LoginContent() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [refused, setRefused] = useState(false);
  const [loading, setLoading] = useState(false);

  const router = useRouter();
  const searchParams = useSearchParams();
  const sessionExpired = searchParams.get('sessionExpired') === '1';
  // Only a register page opened before #6 went live still comes here with this.
  // Once that is a few days ago, this and its line below can go.
  const justRegistered = searchParams.get('registered') === '1';
  const passwordReset = searchParams.get('reset') === '1';
  const signedOutAfter = searchParams.get('signedOut');

  // Only a path inside the app: an address from the link must not send a
  // signed-in person to another site.
  const rawCallbackUrl = searchParams.get('callbackUrl');
  const callbackPath =
    rawCallbackUrl && rawCallbackUrl.startsWith('/') && !rawCallbackUrl.startsWith('//') ? rawCallbackUrl : null;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (loading) return;
    // The button stays usable: pressing it says what is missing.
    if (!email.trim() || !password) {
      setRefused(false);
      setError(!email.trim() ? 'กรุณากรอกอีเมล' : 'กรุณากรอกรหัสผ่าน');
      return;
    }
    setLoading(true);
    setError('');
    setRefused(false);

    try {
      const res = await signIn('credentials', { redirect: false, username: email, password });

      if (res?.error) {
        setRefused(true);
        setError(
          res.error === TOO_MANY_LOGIN_ATTEMPTS
            ? 'ลองเข้าสู่ระบบผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่ หรือกด "ลืมรหัสผ่าน"'
            : res.error === ACCOUNT_SUSPENDED
              ? 'บัญชีนี้ถูกระงับการใช้งานโดยผู้ดูแลระบบ'
              : 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
        );
        setLoading(false);
        return;
      }

      const sessionData = (await fetch('/api/auth/session', { cache: 'no-store' })
        .then((r) => r.json())
        .catch(() => null)) as { user?: { role?: string } } | null;

      router.push(callbackPath ?? (sessionData?.user?.role === 'admin' ? '/admin' : '/dashboard'));
      router.refresh();
    } catch {
      setError('เข้าสู่ระบบไม่สำเร็จ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง');
      setLoading(false);
    }
  };

  return (
    <AuthFrame
      title="เข้าสู่ระบบ"
      intro
      footer={
        <p>
          ยังไม่มีบัญชี?{' '}
          <Link href="/register" className="font-semibold text-ink underline underline-offset-4">
            สมัครสมาชิก
          </Link>
        </p>
      }
    >
      {sessionExpired ? (
        <p className="note note-warn mb-4">หมดเวลาใช้งานแล้ว กรุณาเข้าสู่ระบบอีกครั้ง</p>
      ) : null}
      {signedOutAfter === 'password' ? (
        <p className="note note-warn mb-4">เปลี่ยนรหัสผ่านแล้ว แต่เครื่องนี้ถูกออกจากระบบด้วย กรุณาเข้าสู่ระบบด้วยรหัสผ่านใหม่</p>
      ) : signedOutAfter === 'sessions' ? (
        <p className="note note-warn mb-4">ออกจากระบบที่อุปกรณ์อื่นแล้ว แต่เครื่องนี้ถูกออกจากระบบด้วย กรุณาเข้าสู่ระบบอีกครั้ง</p>
      ) : null}
      {justRegistered ? (
        <p className="note note-warn mb-4">เช็กอีเมลของคุณ แล้วเปิดลิงก์เพื่อยืนยันก่อน จึงจะเข้าสู่ระบบได้</p>
      ) : null}
      {passwordReset ? (
        <p className="note note-ok mb-4">ตั้งรหัสผ่านใหม่แล้ว เข้าสู่ระบบด้วยรหัสผ่านใหม่ได้เลย</p>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <TextField
          label="อีเมล"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError('');
          }}
        />

        <div>
          <PasswordField
            label="รหัสผ่าน"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setError('');
            }}
          />
          <p className="mt-2 text-right">
            <Link href="/forgot-password" className="touch-target text-sm font-semibold text-ink-soft underline underline-offset-4">
              ลืมรหัสผ่าน
            </Link>
          </p>
        </div>

        {error ? (
          <p className="note note-error" role="alert">
            {error}
          </p>
        ) : null}
        {/* After every refused sign-in, whatever the reason: a hint for some addresses only would tell which have an account. */}
        {error && refused ? (
          <p className="text-ink-soft">
            เพิ่งสมัครใช่ไหม?{' '}
            <Link href="/verify-email" className="touch-target font-semibold text-ink underline underline-offset-4">
              ยืนยันอีเมลก่อน
            </Link>
          </p>
        ) : null}

        <button type="submit" className="btn btn-primary btn-block" disabled={loading}>
          {loading ? 'กำลังเข้าสู่ระบบ…' : 'เข้าสู่ระบบ'}
        </button>
      </form>
    </AuthFrame>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <LoginContent />
    </Suspense>
  );
}
