'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import AuthFrame from '@/app/components/AuthFrame';
import LinkRules from '@/components/account/LinkRules';
import { TextField } from '@/components/ui/Bits';
import { ApiError, api, errorText } from '@/lib/client/api';
import { isEmailAddress } from '@/lib/emailAddress';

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
const NewLink = () => (
  <Link href="/verify-email" className="btn btn-quiet btn-block mt-3">
    ขอลิงก์ใหม่
  </Link>
);
const Settings = () => (
  <Link href="/settings" className="btn btn-primary btn-block mt-3">
    ไปหน้าตั้งค่า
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

/** Without a link: asks for a new one. What it says after sending is the same for every address. */
function SendAgain() {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    const typed = email.trim();
    if (!isEmailAddress(typed)) {
      setError('กรุณากรอกอีเมลที่ใช้สมัคร');
      return;
    }
    setSending(true);
    setError('');
    try {
      await api('/api/auth/resend-verification', { method: 'POST', json: { email: typed } });
      setSentTo(typed);
      window.scrollTo(0, 0);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSending(false);
    }
  };

  if (sentTo) {
    return (
      <AuthFrame title="เช็กอีเมลของคุณ">
        <p className="text-ink" role="status">
          รับคำขอแล้ว ถ้า <span className="font-semibold break-all">{sentTo}</span> มีการสมัครที่รอยืนยัน ให้เช็กอีเมลนั้น
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-ink-soft">
          <LinkRules />
          <li>ถ้าสมัครไว้เกิน 24 ชั่วโมงแล้ว กรุณาสมัครใหม่</li>
        </ul>
        <button type="button" className="btn btn-quiet btn-block mt-6" onClick={() => setSentTo('')}>
          ส่งอีกครั้ง หรือใช้อีเมลอื่น
        </button>
        <SignIn quiet />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="ขอลิงก์ยืนยันอีกครั้ง"
      lead="สำหรับคนที่สมัครแล้วแต่ยังไม่ได้ยืนยันอีเมล"
      footer={
        <p>
          ยังไม่ได้สมัคร หรือสมัครไว้เกิน 24 ชั่วโมง?{' '}
          <Link href="/register" className="font-semibold text-ink underline underline-offset-4">
            สมัครสมาชิก
          </Link>
        </p>
      }
    >
      <form onSubmit={send} className="space-y-4" noValidate>
        <TextField
          label="อีเมล"
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={254}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError('');
          }}
          error={error}
        />
        <button type="submit" className="btn btn-primary btn-block" disabled={sending}>
          {sending ? 'กำลังส่ง…' : 'ส่งลิงก์อีกครั้ง'}
        </button>
      </form>
      <SignIn quiet />
    </AuthFrame>
  );
}

/**
 * The page of the mailed link. Opening it sends nothing: programs that scan
 * mail open links and may run the page, so only the button confirms.
 */
export default function VerifyEmailClient() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  // Only for the words before the press: the server answers what the link was for.
  const forAccount = params.get('kind') === 'confirm';
  const [state, setState] = useState<'ask' | 'sending' | 'registered' | 'verified'>('ask');
  const [error, setError] = useState('');
  const [refusal, setRefusal] = useState<Refusal>(null);

  const confirm = async () => {
    if (state === 'sending') return;
    setState('sending');
    setError('');
    try {
      const { kind } = await api<{ kind: string }>('/api/auth/verify-email', { method: 'POST', json: { token } });
      setState(kind === 'confirm' ? 'verified' : 'registered');
    } catch (failure) {
      setError(errorText(failure));
      setRefusal(failure instanceof ApiError ? (failure.body as Refusal) : null);
      setState('ask');
    }
  };

  if (!token) return <SendAgain />;

  if (state === 'registered') {
    return (
      <AuthFrame title="ยืนยันอีเมลแล้ว">
        <p className="note note-ok" role="status">
          สร้างบัญชีของคุณแล้ว เข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่สมัครไว้ได้เลย
        </p>
        <SignIn />
      </AuthFrame>
    );
  }

  if (state === 'verified') {
    return (
      <AuthFrame title="ยืนยันอีเมลแล้ว">
        <p className="note note-ok" role="status">
          อีเมลของบัญชีคุณยืนยันแล้ว ใช้งานต่อได้ตามปกติ
        </p>
        <Settings />
      </AuthFrame>
    );
  }

  if (refusal?.reason === 'invalid' && forAccount) {
    return (
      <Ended message={error}>
        <ul className="list-disc space-y-1 pl-5 text-ink-soft">
          <li>ถ้าเคยกดยืนยันแล้ว อีเมลอาจยืนยันเรียบร้อยแล้ว ดูได้ที่หน้าตั้งค่า</li>
          <li>ถ้าได้อีเมลหลายฉบับ ใช้ลิงก์จากฉบับล่าสุด</li>
          <li>ลิงก์ใช้ได้ 24 ชั่วโมง ถ้าเกินแล้ว ขอลิงก์ใหม่ได้ที่หน้าตั้งค่า</li>
        </ul>
        <Settings />
      </Ended>
    );
  }

  if (refusal?.reason === 'invalid') {
    return (
      <Ended message={error}>
        <ul className="list-disc space-y-1 pl-5 text-ink-soft">
          <li>ถ้าเคยกดยืนยันแล้ว ลองเข้าสู่ระบบก่อน ถ้าเข้าไม่ได้ กรุณาสมัครใหม่</li>
          <li>
            ถ้าได้อีเมลหลายฉบับ ใช้ลิงก์จากฉบับล่าสุด ถ้ายังใช้ไม่ได้ รอ 1 ชั่วโมงแล้วขอลิงก์ใหม่ ชื่อและเลขท้ายบัญชีในอีเมลต้องเป็นของคุณ ถ้าไม่ใช่ อย่ากดยืนยัน
          </li>
          <li>ลิงก์ใช้ได้ 24 ชั่วโมง ถ้าเกินแล้ว กรุณาสมัครใหม่</li>
        </ul>
        <SignIn />
        <NewLink />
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
    <AuthFrame
      title="ยืนยันอีเมล"
      lead={forAccount ? 'กดปุ่มนี้เพื่อยืนยันว่าอีเมลของบัญชี SmartBill นี้เป็นของคุณ' : 'กดปุ่มนี้เพื่อสร้างบัญชี SmartBill ของคุณ'}
    >
      {error ? (
        <p className="note note-error mb-4" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="btn btn-primary btn-block" onClick={confirm} disabled={state === 'sending'}>
        {state === 'sending' ? 'กำลังยืนยัน…' : 'ยืนยันอีเมลของฉัน'}
      </button>
      <p className="mt-4 text-ink-soft">
        {forAccount
          ? 'ถ้าคุณไม่ได้ขอลิงก์นี้ หรือไม่มีบัญชี SmartBill ปิดหน้านี้ได้เลย อย่ากดยืนยัน'
          : 'ถ้าคุณไม่ได้สมัคร ปิดหน้านี้ได้เลย จะไม่มีการสร้างบัญชี'}
      </p>
    </AuthFrame>
  );
}
