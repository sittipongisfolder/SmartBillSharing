'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import AuthFrame from '@/app/components/AuthFrame';
import { ApiError, api, errorText } from '@/lib/client/api';

type Refusal = { reason?: string; field?: string } | null;

const SignIn = ({ quiet = false }: { quiet?: boolean }) => (
  <Link href="/login" className={`btn btn-block mt-3 ${quiet ? 'btn-quiet' : 'btn-primary'}`}>
    เข้าสู่ระบบ
  </Link>
);
const RegisterAgain = ({ quiet = false }: { quiet?: boolean }) => (
  <Link href="/register" className={`btn btn-block mt-3 ${quiet ? 'btn-quiet' : 'btn-primary'}`}>
    สมัครใหม่
  </Link>
);

/** The link did not work and pressing again cannot help: what happened, and what to do now. */
function Ended({ message, children }: { message: string; children: ReactNode }) {
  return (
    <AuthFrame title="ยืนยันอีเมลไม่ได้">
      <p className="note note-error mb-4" role="alert">
        {message}
      </p>
      {children}
    </AuthFrame>
  );
}

/**
 * The page of the mailed link. Opening it sends nothing: programs that scan
 * mail open links and may run the page, so only the button confirms.
 */
export default function VerifyEmailClient() {
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<'ask' | 'sending' | 'done'>('ask');
  const [error, setError] = useState('');
  const [refusal, setRefusal] = useState<Refusal>(null);

  const confirm = async () => {
    if (state === 'sending') return;
    setState('sending');
    setError('');
    try {
      await api('/api/auth/verify-email', { method: 'POST', json: { token } });
      setState('done');
    } catch (failure) {
      setError(errorText(failure));
      setRefusal(failure instanceof ApiError ? (failure.body as Refusal) : null);
      setState('ask');
    }
  };

  if (state === 'done') {
    return (
      <AuthFrame title="ยืนยันอีเมลแล้ว">
        <p className="note note-ok" role="status">
          สร้างบัญชีของคุณแล้ว เข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่สมัครไว้ได้เลย
        </p>
        <SignIn />
      </AuthFrame>
    );
  }

  if (!token) {
    return (
      <Ended message="ลิงก์ไม่ครบ">
        <p className="text-ink-soft">กรุณากดลิงก์จากอีเมลอีกครั้ง ถ้าไม่มีอีเมลแล้ว สมัครใหม่เพื่อรับลิงก์ใหม่ได้</p>
        <RegisterAgain />
      </Ended>
    );
  }

  if (refusal?.reason === 'invalid') {
    return (
      <Ended message={error}>
        <ul className="list-disc space-y-1 pl-5 text-ink-soft">
          <li>ถ้าเคยกดยืนยันแล้ว ลองเข้าสู่ระบบก่อน ถ้าเข้าไม่ได้ กรุณาสมัครใหม่</li>
          <li>
            ถ้าได้อีเมลหลายฉบับ ใช้ลิงก์จากฉบับล่าสุด แต่ชื่อและเลขท้ายบัญชีในอีเมลต้องเป็นของคุณ ถ้าไม่ใช่ อย่ากดยืนยัน
          </li>
          <li>ลิงก์ใช้ได้ 24 ชั่วโมง ถ้าเกินแล้ว กรุณาสมัครใหม่</li>
        </ul>
        <SignIn />
        <RegisterAgain quiet />
      </Ended>
    );
  }

  if (refusal?.reason === 'taken' && refusal.field === 'email') {
    return (
      <Ended message={error}>
        <p className="text-ink-soft">อีเมลนี้มีบัญชีอยู่แล้ว เข้าสู่ระบบด้วยบัญชีนั้น หรือกด “ลืมรหัสผ่าน” ในหน้าเข้าสู่ระบบ</p>
        <SignIn />
      </Ended>
    );
  }

  if (refusal?.reason === 'taken') {
    return (
      <Ended message={error}>
        <p className="text-ink-soft">มีคนใช้ไปก่อนที่คุณจะกดยืนยัน จึงยังไม่ได้สร้างบัญชี กรุณาสมัครใหม่โดยเปลี่ยนข้อมูลนี้</p>
        <RegisterAgain />
      </Ended>
    );
  }

  return (
    <AuthFrame title="ยืนยันอีเมล" lead="กดปุ่มนี้เพื่อสร้างบัญชี SmartBill ของคุณ">
      {error ? (
        <p className="note note-error mb-4" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="btn btn-primary btn-block" onClick={confirm} disabled={state === 'sending'}>
        {state === 'sending' ? 'กำลังยืนยัน…' : 'ยืนยันอีเมลของฉัน'}
      </button>
      <p className="mt-4 text-ink-soft">ถ้าคุณไม่ได้สมัคร ปิดหน้านี้ได้เลย จะไม่มีการสร้างบัญชี</p>
    </AuthFrame>
  );
}
