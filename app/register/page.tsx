'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import AuthFrame from '@/app/components/AuthFrame';
import LinkRules from '@/components/account/LinkRules';
import BankPicker from '@/components/BankPicker';
import { PasswordField, TextField } from '@/components/ui/Bits';
import { api, errorText } from '@/lib/client/api';
import { isEmailAddress } from '@/lib/emailAddress';

const onlyDigits = (s: string) => s.replace(/\D/g, '');

// The same rule as the server (lib/validation.ts): checked here only so the
// person hears about it before sending.
const passwordOk = (s: string) => s.length >= 8 && /\p{L}/u.test(s) && /\d/.test(s);

type Errors = Partial<Record<'username' | 'email' | 'password' | 'confirm' | 'bank' | 'account' | 'promptPay', string>>;

export default function RegisterPage() {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [bank, setBank] = useState('');
  const [account, setAccount] = useState('');
  const [promptPay, setPromptPay] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [resend, setResend] = useState<'idle' | 'sending' | 'asked'>('idle');
  const [resendError, setResendError] = useState('');

  const clearError = (key: keyof Errors) => setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));

  const validate = (): Errors => {
    const e: Errors = {};
    if (!username.trim()) e.username = 'กรุณากรอกชื่อที่เพื่อนจะเห็น';
    if (!isEmailAddress(email.trim())) e.email = 'กรุณากรอกอีเมลที่ใช้งานได้';
    if (!passwordOk(password)) e.password = 'อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข';
    if (confirm !== password) e.confirm = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
    if (!bank) e.bank = 'กรุณาเลือกธนาคาร';
    if (account.length < 10 || account.length > 12) e.account = 'เลขบัญชี 10–12 หลัก';
    if (promptPay && !/^0\d{9}$/.test(promptPay)) e.promptPay = 'เบอร์ 10 หลัก ขึ้นต้นด้วย 0';
    return e;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');

    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setSubmitting(true);
    try {
      await api('/api/register', {
        method: 'POST',
        json: {
          username: username.trim(),
          email: email.trim(),
          password,
          bank,
          bankAccountNumber: account,
          promptPayPhone: promptPay || undefined,
        },
      });
      setSentTo(email.trim());
      setResend('idle');
      setResendError('');
      window.scrollTo(0, 0);
    } catch (error) {
      setFormError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  };

  const sendAgain = async () => {
    if (resend === 'sending') return;
    setResend('sending');
    setResendError('');
    try {
      await api('/api/auth/resend-verification', { method: 'POST', json: { email: sentTo } });
      setResend('asked');
    } catch (error) {
      setResendError(errorText(error));
      setResend('idle');
    }
  };

  if (sentTo) {
    // Both cases are told to everyone: the page does not know, and must not
    // show, whether the address has an account. Its owner learns it by mail.
    return (
      <AuthFrame
        title="เช็กอีเมลของคุณ"
        footer={
          <p>
            ยืนยันแล้ว?{' '}
            <Link href="/login" className="font-semibold text-ink underline underline-offset-4">
              เข้าสู่ระบบ
            </Link>
          </p>
        }
      >
        <p className="text-ink" role="status">
          เช็กอีเมลที่ <span className="font-semibold break-all">{sentTo}</span> แล้วทำตามที่อีเมลบอก
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-ink-soft">
          <li>ถ้ายังไม่มีบัญชี บัญชีจะถูกสร้างเมื่อเปิดลิงก์ในอีเมลแล้วกดยืนยัน ลิงก์ใช้ได้ 24 ชั่วโมง และใช้ได้ครั้งเดียว</li>
          <li>
            ถ้ามีบัญชีด้วยอีเมลนี้อยู่แล้ว จะไม่มีลิงก์ยืนยันและไม่มีการสร้างบัญชีใหม่ ให้เข้าสู่ระบบ หรือ{' '}
            <Link href="/forgot-password" className="font-semibold text-ink underline underline-offset-4">
              ตั้งรหัสผ่านใหม่
            </Link>
          </li>
          <LinkRules />
        </ul>
        {resend === 'asked' ? (
          <p className="note note-ok mt-4" role="status">
            รับคำขอแล้ว ถ้ามีการสมัครที่รอยืนยัน ให้เช็กอีเมลอีกครั้ง
          </p>
        ) : null}
        {resendError ? (
          <p className="note note-error mt-4" role="alert">
            {resendError}
          </p>
        ) : null}
        <button type="button" className="btn btn-primary btn-block mt-6" onClick={sendAgain} disabled={resend === 'sending'}>
          {resend === 'sending' ? 'กำลังส่ง…' : 'ส่งลิงก์อีกครั้ง'}
        </button>
        <button type="button" className="btn btn-quiet btn-block mt-3" onClick={() => setSentTo('')}>
          กลับไปตรวจข้อมูล
        </button>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="สมัครสมาชิก"
      lead="ใช้ชื่อและบัญชีที่เพื่อนจะโอนเงินเข้า"
      footer={
        <p>
          มีบัญชีอยู่แล้ว?{' '}
          <Link href="/login" className="font-semibold text-ink underline underline-offset-4">
            เข้าสู่ระบบ
          </Link>
        </p>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <TextField
          label="ชื่อที่เพื่อนจะเห็น"
          autoComplete="nickname"
          maxLength={30}
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
            clearError('username');
          }}
          error={errors.username}
        />
        <TextField
          label="อีเมล"
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={254}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            clearError('email');
          }}
          error={errors.email}
          hint="ใช้ยืนยันการสมัคร กรุณาใช้อีเมลที่เปิดอ่านได้จริง"
        />
        <PasswordField
          label="รหัสผ่าน"
          autoComplete="new-password"
          maxLength={72}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            clearError('password');
          }}
          error={errors.password}
          hint="อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข"
        />
        <PasswordField
          label="ยืนยันรหัสผ่าน"
          autoComplete="new-password"
          maxLength={72}
          value={confirm}
          onChange={(e) => {
            setConfirm(e.target.value);
            clearError('confirm');
          }}
          error={errors.confirm}
        />

        <fieldset className="space-y-4 border-t border-line pt-4">
          <legend className="mb-1 font-display font-semibold text-ink">บัญชีรับเงิน</legend>
          <BankPicker
            value={bank}
            onChange={(value) => {
              setBank(value);
              clearError('bank');
            }}
            error={errors.bank}
          />
          <TextField
            label="เลขที่บัญชี"
            inputMode="numeric"
            autoComplete="off"
            value={account}
            onChange={(e) => {
            setAccount(onlyDigits(e.target.value).slice(0, 12));
            clearError('account');
          }}
            error={errors.account}
            hint="ตัวเลขอย่างเดียว ไม่ต้องใส่ขีด"
          />
          <TextField
            label="เบอร์พร้อมเพย์ (ไม่บังคับ)"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            value={promptPay}
            onChange={(e) => {
            setPromptPay(onlyDigits(e.target.value).slice(0, 10));
            clearError('promptPay');
          }}
            error={errors.promptPay}
            hint="ถ้าใส่ เพื่อนจะสแกน QR จ่ายให้คุณได้ทันที"
          />
        </fieldset>

        {formError ? (
          <p className="note note-error" role="alert">
            {formError}
          </p>
        ) : null}

        <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
          {submitting ? 'กำลังสมัคร…' : 'สมัครสมาชิก'}
        </button>
      </form>
    </AuthFrame>
  );
}
