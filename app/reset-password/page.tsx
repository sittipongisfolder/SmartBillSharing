'use client';

import { Suspense, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import AuthFrame from '@/app/components/AuthFrame';
import { PasswordField } from '@/components/ui/Bits';
import { api, errorText } from '@/lib/client/api';

const passwordOk = (s: string) => s.length >= 8 && /\p{L}/u.test(s) && /\d/.test(s);

function ResetPasswordContent() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldError, setFieldError] = useState<{ password?: string; confirm?: string }>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loading) return;
    setError('');

    const found: { password?: string; confirm?: string } = {};
    if (!passwordOk(password)) found.password = 'อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข';
    if (confirm !== password) found.confirm = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
    setFieldError(found);
    if (Object.keys(found).length > 0) return;

    setLoading(true);
    try {
      await api('/api/auth/reset-password', { method: 'POST', json: { token, password } });
      router.push('/login?reset=1');
    } catch (submitError) {
      setError(errorText(submitError));
      setLoading(false);
    }
  };

  if (!token) {
    return (
      <AuthFrame title="ลิงก์ไม่ครบ">
        <p className="note note-warn">
          ลิงก์นี้ไม่มีรหัสสำหรับตั้งรหัสผ่านใหม่ กรุณากดลิงก์จากอีเมลอีกครั้ง หรือขอลิงก์ใหม่
        </p>
        <Link href="/forgot-password" className="btn btn-primary btn-block mt-4">
          ขอลิงก์ใหม่
        </Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="ตั้งรหัสผ่านใหม่"
      lead="ลิงก์นี้ใช้ได้ 30 นาทีหลังขอ"
      footer={
        <Link href="/login" className="font-semibold text-ink underline underline-offset-4">
          กลับไปเข้าสู่ระบบ
        </Link>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <PasswordField
          label="รหัสผ่านใหม่"
          autoComplete="new-password"
          maxLength={72}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fieldError.password}
          hint="อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข"
        />
        <PasswordField
          label="ยืนยันรหัสผ่านใหม่"
          autoComplete="new-password"
          maxLength={72}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={fieldError.confirm}
        />
        {error ? (
          <div className="note note-error" role="alert">
            {error}{' '}
            <Link href="/forgot-password" className="font-semibold underline">
              ขอลิงก์ใหม่
            </Link>
          </div>
        ) : null}
        <button type="submit" className="btn btn-primary btn-block" disabled={loading}>
          {loading ? 'กำลังบันทึก…' : 'บันทึกรหัสผ่านใหม่'}
        </button>
      </form>
    </AuthFrame>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <ResetPasswordContent />
    </Suspense>
  );
}
