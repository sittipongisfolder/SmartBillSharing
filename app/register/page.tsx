'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import AuthFrame from '@/app/components/AuthFrame';
import BankPicker from '@/components/BankPicker';
import { PasswordField, TextField } from '@/components/ui/Bits';
import { api, errorText } from '@/lib/client/api';

const onlyDigits = (s: string) => s.replace(/\D/g, '');

// The same rule as the server (lib/validation.ts): checked here only so the
// person hears about it before sending.
const passwordOk = (s: string) => s.length >= 8 && /\p{L}/u.test(s) && /\d/.test(s);

type Errors = Partial<Record<'username' | 'email' | 'password' | 'confirm' | 'bank' | 'account' | 'promptPay', string>>;

export default function RegisterPage() {
  const router = useRouter();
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

  const clearError = (key: keyof Errors) => setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));

  const validate = (): Errors => {
    const e: Errors = {};
    if (!username.trim()) e.username = 'กรุณากรอกชื่อที่เพื่อนจะเห็น';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) e.email = 'กรุณากรอกอีเมลที่ใช้งานได้';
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
      router.push('/login?registered=1');
    } catch (error) {
      setFormError(errorText(error));
      setSubmitting(false);
    }
  };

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
          hint="ใช้รับลิงก์ตั้งรหัสผ่านใหม่ กรุณาใช้อีเมลที่เปิดอ่านได้จริง"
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
