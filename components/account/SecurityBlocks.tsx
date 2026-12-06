'use client';

import { useState, type FormEvent } from 'react';
import { signOut, useSession } from 'next-auth/react';
import { PasswordField } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { announceServerEnd } from '@/lib/client/sessionEnd';

const passwordOk = (s: string) => s.length >= 8 && /\p{L}/u.test(s) && /\d/.test(s);

// Shared by the settings page (Users) and the admin account page, so a fix to
// either block reaches both.

export function PasswordSection() {
  const { toast } = useFeedback();
  const { update } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ next?: string; confirm?: string }>({});
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');
    const found: typeof errors = {};
    if (!passwordOk(next)) found.next = 'อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข';
    if (confirm !== next) found.confirm = 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';
    setErrors(found);
    if (Object.keys(found).length > 0 || !current) {
      if (!current) setFormError('กรุณากรอกรหัสผ่านปัจจุบัน');
      return;
    }
    setSaving(true);
    try {
      const result = await api<{ keepSessionKey?: string }>('/api/account/change-password', {
        method: 'POST',
        json: { currentPassword: current, newPassword: next },
      });
      // Other sessions are signed out; this one stays by showing the one-time key.
      if (!(await keepThisSession(update, result.keepSessionKey, 'password'))) return;
      toast.ok('เปลี่ยนรหัสผ่านแล้ว ที่อื่นที่เข้าสู่ระบบไว้ (อุปกรณ์หรือหน้าต่างอื่น) จะถูกออกจากระบบ');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-4 sm:max-w-sm" noValidate>
      <PasswordField
        label="รหัสผ่านปัจจุบัน"
        autoComplete="current-password"
        value={current}
        onChange={(e) => {
          setCurrent(e.target.value);
          setFormError('');
        }}
      />
      <PasswordField
        label="รหัสผ่านใหม่"
        autoComplete="new-password"
        maxLength={72}
        value={next}
        onChange={(e) => {
          setNext(e.target.value);
          setErrors((prev) => ({ ...prev, next: undefined }));
        }}
        error={errors.next}
        hint="อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข"
      />
      <PasswordField
        label="ยืนยันรหัสผ่านใหม่"
        autoComplete="new-password"
        maxLength={72}
        value={confirm}
        onChange={(e) => {
          setConfirm(e.target.value);
          setErrors((prev) => ({ ...prev, confirm: undefined }));
        }}
        error={errors.confirm}
      />
      {formError ? (
        <p className="note note-error" role="alert">
          {formError}
        </p>
      ) : null}
      <button type="submit" className="btn btn-primary" disabled={saving}>
        {saving ? 'กำลังเปลี่ยน…' : 'เปลี่ยนรหัสผ่าน'}
      </button>
    </form>
  );
}

/**
 * Hands the one-time key to the session so this tab stays signed in. When the
 * session did not survive (the key was refused, or another tab refreshed the
 * session first), the person is told and sent to sign in again rather than
 * shown a success that is not true.
 */
async function keepThisSession(
  update: ReturnType<typeof useSession>['update'],
  key: string | undefined,
  after: 'password' | 'sessions',
): Promise<boolean> {
  // update() answers undefined without asking the server while another
  // update() is still running (a profile save just before): wait and ask again.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const next = await update({ passwordChangeKey: key }).catch(() => null);
    if (next === undefined) {
      await new Promise((r) => window.setTimeout(r, 300));
      continue;
    }
    if (next?.user) return true;
    break;
  }
  // The server ended this session: the other windows show "session expired" (#60).
  announceServerEnd();
  await signOut({ callbackUrl: `/login?signedOut=${after}` });
  return false;
}

/** Sign out every other device, keeping this one. Asks for the password first. */
export function SessionsBlock() {
  const { toast } = useFeedback();
  const { update } = useSession();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!password) {
      setError('กรุณากรอกรหัสผ่านปัจจุบัน');
      return;
    }
    setBusy(true);
    try {
      const result = await api<{ keepSessionKey?: string }>('/api/account/sessions', {
        method: 'POST',
        json: { currentPassword: password },
      });
      if (!(await keepThisSession(update, result.keepSessionKey, 'sessions'))) return;
      toast.ok('ออกจากระบบที่อุปกรณ์อื่นทั้งหมดแล้ว');
      setPassword('');
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-6 border-t border-line-soft pt-5">
      <h3 className="font-display font-semibold text-ink">อุปกรณ์ที่เข้าสู่ระบบ</h3>
      <p className="mt-1 text-ink-soft">ลืมออกจากระบบที่เครื่องอื่น หรือสงสัยว่ามีคนใช้บัญชีของคุณ ให้ออกจากระบบที่อื่นทั้งหมด เครื่องนี้ยังเข้าสู่ระบบอยู่</p>
      {open ? (
        <form onSubmit={submit} className="mt-3 space-y-3 sm:max-w-sm" noValidate>
          <PasswordField
            label="รหัสผ่านปัจจุบัน"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setError('');
            }}
            error={error || undefined}
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'กำลังออกจากระบบที่อื่น…' : 'ออกจากระบบที่อื่น'}
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setOpen(false);
                setPassword('');
                setError('');
              }}
            >
              ยกเลิก
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn btn-quiet mt-3" onClick={() => setOpen(true)}>
          ออกจากระบบทุกอุปกรณ์อื่น
        </button>
      )}
    </div>
  );
}
