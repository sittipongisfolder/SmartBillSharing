'use client';

import { useEffect, useState } from 'react';
import { api, errorText } from '@/lib/client/api';

/**
 * For an account from before email verification: says that its address was never
 * verified, and mails a link when its owner asks. Nothing stops working without
 * it, and nothing is shown when the profile could not be read.
 */
export default function EmailVerificationBanner() {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'hidden' | 'ask' | 'sending' | 'sent'>('hidden');
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    api<{ profile: { email: string; emailVerified: boolean } }>('/api/account/profile')
      .then(({ profile }) => {
        if (!alive || profile.emailVerified !== false) return;
        setEmail(profile.email);
        setState('ask');
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (state === 'hidden') return null;

  const send = async () => {
    if (state === 'sending') return;
    setState('sending');
    setError('');
    try {
      const { emailVerified } = await api<{ emailVerified: boolean }>('/api/account/email-verification', { method: 'POST' });
      // Verified meanwhile, in another tab or by a password reset.
      setState(emailVerified ? 'hidden' : 'sent');
    } catch (failure) {
      setError(errorText(failure));
      // Not back to "sent": this one was not. The error says what holds for an earlier link.
      setState('ask');
    }
  };

  return (
    <section className="note note-warn" aria-labelledby="email-unverified">
      <h2 id="email-unverified" className="font-bold">
        อีเมลนี้ยังไม่ได้ยืนยัน
      </h2>
      {state === 'sent' ? (
        <p className="mt-1" role="status">
          ส่งลิงก์ไปที่ <span className="font-semibold break-all">{email}</span> แล้ว เปิดลิงก์แล้วกดยืนยันภายใน 24 ชั่วโมง ลิงก์ก่อนหน้าจะใช้ไม่ได้
        </p>
      ) : (
        <p className="mt-1">
          ใช้งานได้ตามปกติ แต่ถ้าลืมรหัสผ่าน เราต้องส่งลิงก์ไปที่ <span className="font-semibold break-all">{email}</span>{' '}
          ยืนยันไว้ก่อนว่าคุณเปิดอ่านอีเมลนี้ได้
        </p>
      )}
      {error ? (
        <p className="mt-2 font-semibold text-owe" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={() => void send()} disabled={state === 'sending'}>
        {state === 'sending' ? 'กำลังส่ง…' : state === 'sent' ? 'ส่งอีกครั้ง' : 'ส่งลิงก์ยืนยัน'}
      </button>
    </section>
  );
}
