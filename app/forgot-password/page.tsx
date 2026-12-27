'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import AuthFrame from '@/app/components/AuthFrame';
import { TextField } from '@/components/ui/Bits';
import { api, errorText } from '@/lib/client/api';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loading) return;
    if (!email.trim()) {
      setError('กรุณากรอกอีเมลที่ใช้สมัคร');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await api('/api/auth/forgot-password', { method: 'POST', json: { email } });
      setSentTo(email.trim());
    } catch (submitError) {
      setError(errorText(submitError));
    } finally {
      setLoading(false);
    }
  };

  const footer = (
    <Link href="/login" className="touch-target font-semibold text-ink underline underline-offset-4">
      กลับไปเข้าสู่ระบบ
    </Link>
  );

  if (sentTo) {
    return (
      <AuthFrame title="เช็กอีเมลของคุณ" footer={footer}>
        <p className="text-ink">
          ถ้า <span className="font-semibold break-all">{sentTo}</span> มีบัญชีอยู่ เราส่งลิงก์ตั้งรหัสผ่านใหม่ไปแล้ว
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-ink-soft">
          <li>ลิงก์ใช้ได้ 30 นาที</li>
          <li>ไม่เห็นอีเมล ลองดูในโฟลเดอร์สแปม</li>
          <li>ยังไม่ได้ภายในไม่กี่นาที ตรวจว่าอีเมลถูกต้องแล้วขอใหม่</li>
        </ul>
        <button type="button" className="btn btn-quiet btn-block mt-6" onClick={() => setSentTo('')}>
          ใช้อีเมลอื่น
        </button>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="ลืมรหัสผ่าน" lead="กรอกอีเมลที่ใช้สมัคร แล้วเราจะส่งลิงก์ตั้งรหัสผ่านใหม่ไปให้" footer={footer}>
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <TextField
          label="อีเมล"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError('');
          }}
        />
        {error ? (
          <p className="note note-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn btn-primary btn-block" disabled={loading}>
          {loading ? 'กำลังส่ง…' : 'ส่งลิงก์ตั้งรหัสผ่านใหม่'}
        </button>
      </form>
    </AuthFrame>
  );
}
