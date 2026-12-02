'use client';

import Image from 'next/image';
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import QRCode from 'qrcode';
import { ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import BankPicker from '@/components/BankPicker';
import { Avatar, PasswordField, Spinner, TextField } from '@/components/ui/Bits';
import AccountChecklist, { announceAccountChanged } from '@/components/AccountChecklist';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { formatThaiDateTime } from '@/lib/dates';

const LINE_OA_ID = '@610buebz';
const LINE_ADD_FRIEND_URL = `https://line.me/R/ti/p/${LINE_OA_ID}`;

const onlyDigits = (s: string) => s.replace(/\D/g, '');
const passwordOk = (s: string) => s.length >= 8 && /\p{L}/u.test(s) && /\d/.test(s);

function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="panel scroll-mt-20 p-5" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-lg font-bold text-ink">
        {title}
      </h2>
      {lead ? <p className="mt-1 text-ink-soft">{lead}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function ProfileSection() {
  const { toast } = useFeedback();
  const { update } = useSession();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [bank, setBank] = useState('');
  const [account, setAccount] = useState('');
  const [promptPay, setPromptPay] = useState('');
  const [errors, setErrors] = useState<{ name?: string; account?: string; promptPay?: string }>({});

  useEffect(() => {
    api<{ profile: { name: string; email: string; bank: string; bankAccountNumber: string; promptPayPhone?: string } }>(
      '/api/account/profile',
    )
      .then(({ profile }) => {
        setName(profile.name ?? '');
        setEmail(profile.email ?? '');
        setBank(profile.bank ?? '');
        setAccount(profile.bankAccountNumber ?? '');
        setPromptPay(profile.promptPayPhone ?? '');
      })
      .catch((e) => toast.error(errorText(e)))
      .finally(() => setLoading(false));
  }, [toast]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const found: typeof errors = {};
    if (!name.trim()) found.name = 'กรุณากรอกชื่อ';
    if (account.length < 10 || account.length > 12) found.account = 'เลขบัญชี 10–12 หลัก';
    if (promptPay && !/^0\d{9}$/.test(promptPay)) found.promptPay = 'เบอร์ 10 หลัก ขึ้นต้นด้วย 0';
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setSaving(true);
    try {
      await api('/api/account/profile', {
        method: 'PATCH',
        json: { name: name.trim(), bank, bankAccountNumber: account, promptPayPhone: promptPay },
      });
      toast.ok('บันทึกข้อมูลแล้ว');
      announceAccountChanged();
      void update();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="py-4">
        <Spinner />
      </div>
    );
  }

  return (
    <form onSubmit={save} className="space-y-4" noValidate>
      <TextField
        label="ชื่อที่เพื่อนเห็น"
        value={name}
        maxLength={60}
        onChange={(e) => {
          setName(e.target.value);
          setErrors((prev) => ({ ...prev, name: undefined }));
        }}
        error={errors.name}
      />
      <TextField label="อีเมล" value={email} disabled hint="เปลี่ยนอีเมลไม่ได้ ใช้สำหรับเข้าสู่ระบบและรับลิงก์ตั้งรหัสผ่าน" />
      <div className="grid gap-4 sm:grid-cols-2">
        <BankPicker value={bank} onChange={setBank} />
        <TextField
          label="เลขที่บัญชี"
          inputMode="numeric"
          value={account}
          onChange={(e) => {
            setAccount(onlyDigits(e.target.value).slice(0, 12));
            setErrors((prev) => ({ ...prev, account: undefined }));
          }}
          error={errors.account}
        />
      </div>
      <TextField
        label="เบอร์พร้อมเพย์ (ไม่บังคับ)"
        type="tel"
        inputMode="numeric"
        value={promptPay}
        onChange={(e) => {
          setPromptPay(onlyDigits(e.target.value).slice(0, 10));
          setErrors((prev) => ({ ...prev, promptPay: undefined }));
        }}
        error={errors.promptPay}
        hint="ถ้าใส่ หน้าจ่ายเงินจะมี QR พร้อมเพย์ให้เพื่อนสแกนจ่ายคุณ ลบออกได้โดยเว้นว่างแล้วบันทึก"
      />
      <button type="submit" className="btn btn-primary" disabled={saving}>
        {saving ? 'กำลังบันทึก…' : 'บันทึกข้อมูล'}
      </button>
    </form>
  );
}

function PasswordSection() {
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

type LineStatus = { linked: boolean; linkedAt: string | null };

function NotificationsSection() {
  const { toast, confirm } = useFeedback();
  const [status, setStatus] = useState<LineStatus | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [daily, setDaily] = useState<boolean | null>(null);
  const [savingDaily, setSavingDaily] = useState(false);
  const lastLinked = useRef<boolean | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const data = await api<{ linked: boolean; linkedAt: string | null }>('/api/line/status');
      setStatus({ linked: data.linked, linkedAt: data.linkedAt ?? null });
      // The checklist reads LINE too: tell it when the link changed here.
      if (lastLinked.current !== null && lastLinked.current !== data.linked) announceAccountChanged();
      lastLinked.current = data.linked;
      if (data.linked) setCode(null);
    } catch {
      setStatus({ linked: false, linkedAt: null });
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    api<{ settings: { dailySummaryEnabled?: boolean } }>('/api/notifications/settings')
      .then((d) => setDaily(d.settings.dailySummaryEnabled ?? true))
      .catch(() => setDaily(true));
    QRCode.toDataURL(LINE_ADD_FRIEND_URL, { width: 176, margin: 1, color: { dark: '#16233b' } })
      .then(setQr)
      .catch(() => setQr(null));
  }, [loadStatus]);

  // After a code is shown, the page notices the link made in LINE without a reload.
  useEffect(() => {
    if (!code || status?.linked) return;
    const timer = window.setInterval(() => void loadStatus(), 4000);
    return () => window.clearInterval(timer);
  }, [code, status?.linked, loadStatus]);

  const requestCode = async () => {
    setRequesting(true);
    try {
      const data = await api<{ code: string; expiresAt: string }>('/api/line/link-code', { method: 'POST' });
      setCode({ code: data.code, expiresAt: data.expiresAt });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setRequesting(false);
    }
  };

  const unlink = async () => {
    const yes = await confirm({
      title: 'เลิกเชื่อม LINE?',
      body: 'คุณจะไม่ได้รับแจ้งเตือนบิลทาง LINE อีก จนกว่าจะเชื่อมใหม่',
      confirmText: 'เลิกเชื่อม',
      danger: true,
    });
    if (!yes) return;
    try {
      await api('/api/line/unlink', { method: 'POST' });
      toast.ok('เลิกเชื่อม LINE แล้ว');
      await loadStatus();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const setDailySummary = async (value: boolean) => {
    setDaily(value);
    setSavingDaily(true);
    try {
      await api('/api/notifications/settings', { method: 'PATCH', json: { dailySummaryEnabled: value } });
      toast.ok(value ? 'เปิดสรุปยอดค้างรายวันแล้ว' : 'ปิดสรุปยอดค้างรายวันแล้ว');
    } catch (e) {
      setDaily(!value);
      toast.error(errorText(e));
    } finally {
      setSavingDaily(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="font-display font-semibold text-ink">LINE</h3>
        {status === null ? (
          <div className="py-3">
            <Spinner />
          </div>
        ) : status.linked ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <p className="text-ink">
              <span className="font-semibold text-paid">เชื่อมแล้ว</span>
              {status.linkedAt ? <span className="text-ink-soft"> ตั้งแต่ {formatThaiDateTime(status.linkedAt)}</span> : null}
            </p>
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void unlink()}>
              เลิกเชื่อม
            </button>
          </div>
        ) : (
          <div className="mt-2 grid gap-5 sm:grid-cols-[auto_minmax(0,1fr)]">
            <div className="flex flex-col items-center">
              {qr ? <Image src={qr} alt={`QR เพิ่มเพื่อน LINE ${LINE_OA_ID}`} width={128} height={128} unoptimized className="h-32 w-32 rounded-lg border border-line" /> : null}
              <a href={LINE_ADD_FRIEND_URL} target="_blank" rel="noreferrer" className="mt-2 text-sm font-semibold text-ink underline">
                เพิ่มเพื่อน {LINE_OA_ID}
              </a>
            </div>
            <ol className="list-decimal space-y-2 pl-5 text-ink">
              <li>เพิ่ม SmartBill เป็นเพื่อนใน LINE</li>
              <li>
                ขอรหัส แล้วพิมพ์ในแชท SmartBill ว่า <span className="font-semibold">LINK</span> ตามด้วยรหัส
                {code ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="amount rounded-lg border border-line bg-table px-3 py-1.5 text-2xl font-bold tracking-[0.2em]">
                      LINK {code.code}
                    </span>
                    <button
                      type="button"
                      className="btn btn-quiet btn-sm"
                      onClick={() =>
                        navigator.clipboard
                          .writeText(`LINK ${code.code}`)
                          .then(() => toast.ok('คัดลอกแล้ว ไปวางในแชท LINE ได้เลย'))
                          .catch(() => toast.error('คัดลอกไม่ได้ กรุณาพิมพ์เอง'))
                      }
                    >
                      <ClipboardDocumentIcon className="h-5 w-5" aria-hidden="true" />
                      คัดลอก
                    </button>
                    <p className="w-full text-sm text-ink-soft">
                      ใช้ได้ถึง {formatThaiDateTime(code.expiresAt)} · หน้านี้จะขึ้นว่าเชื่อมแล้วเองเมื่อพิมพ์สำเร็จ
                    </p>
                  </div>
                ) : (
                  <div className="mt-2">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void requestCode()} disabled={requesting}>
                      {requesting ? 'กำลังขอรหัส…' : 'ขอรหัสเชื่อม LINE'}
                    </button>
                  </div>
                )}
              </li>
            </ol>
          </div>
        )}
      </div>

      <div className="border-t border-line-soft pt-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 id="daily-label" className="font-display font-semibold text-ink">
              สรุปยอดค้างรายวัน
            </h3>
            <p className="mt-1 text-ink-soft">ทุกวัน 16:00 น. บอกว่าคุณยังค้างจ่ายกี่บิล รวมเท่าไร (ส่งเฉพาะวันที่มียอดค้าง)</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={daily ?? false}
            aria-labelledby="daily-label"
            disabled={daily === null || savingDaily}
            onClick={() => void setDailySummary(!daily)}
            className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors ${
              daily ? 'bg-ink' : 'bg-line'
            } disabled:opacity-50`}
          >
            <span
              className={`inline-block h-6 w-6 rounded-full bg-white shadow transition-transform ${daily ? 'translate-x-7' : 'translate-x-1'}`}
            />
          </button>
        </div>
        <p className="mt-2 text-sm text-ink-soft">แจ้งเตือนเรื่องบิลอื่น ๆ (มีคนเพิ่มคุณในบิล มีคนจ่าย บิลจ่ายครบ) เปิดไว้เสมอ</p>
      </div>
    </div>
  );
}

const SECTIONS = [
  { id: 'profile', title: 'บัญชีรับเงิน' },
  { id: 'notifications', title: 'การแจ้งเตือน' },
  { id: 'security', title: 'ความปลอดภัย' },
];

function IdentityCard() {
  const { data: session } = useSession();
  const name = session?.user?.name ?? '';
  return (
    <div className="flex items-center gap-4">
      <Avatar name={name} size="lg" />
      <div className="min-w-0">
        <p className="truncate font-display text-xl font-bold text-ink">{name}</p>
        <p className="truncate text-ink-soft">{session?.user?.email}</p>
      </div>
    </div>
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
  await signOut({ callbackUrl: `/login?signedOut=${after}` });
  return false;
}

/** Sign out every other device, keeping this one. Asks for the password first. */
function SessionsBlock() {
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

/** Kept apart from everything else on the page, as a way out rather than a setting. */
function SignOutBlock() {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-line px-4 py-3">
      <p className="text-ink-soft">ออกจากระบบที่เครื่องนี้</p>
      <button type="button" className="btn btn-danger btn-sm" onClick={() => signOut({ callbackUrl: '/login' })}>
        ออกจากระบบ
      </button>
    </div>
  );
}

function SettingsPageInner() {
  const searchParams = useSearchParams();
  const tab = searchParams.get('tab');

  useEffect(() => {
    const id = tab === 'password' ? 'security' : tab;
    if (id === 'notifications' || id === 'security' || id === 'profile') {
      document.getElementById(id)?.scrollIntoView({ block: 'start' });
    }
  }, [tab]);

  return (
    <main className="mx-auto max-w-5xl px-4 pt-6">
      <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
        {/* Wide screens: where each part of the settings is, always in view. */}
        <nav aria-label="ส่วนของหน้าตั้งค่า" className="hidden lg:block">
          <div className="sticky top-20 space-y-1">
            <h1 className="mb-3 text-2xl font-bold text-ink">ตั้งค่า</h1>
            {SECTIONS.map((sec) => (
              <a
                key={sec.id}
                href={`#${sec.id}`}
                className="block rounded-lg px-3 py-2 font-display font-semibold text-ink-soft hover:bg-paper hover:text-ink"
              >
                {sec.title}
              </a>
            ))}
          </div>
        </nav>

        <div className="min-w-0 space-y-5">
          <h1 className="text-2xl font-bold text-ink lg:hidden">ตั้งค่า</h1>
          <IdentityCard />
          <AccountChecklist />
          <Section id="profile" title="บัญชีรับเงิน" lead="เพื่อนจะโอนเงินเข้าบัญชีนี้ และระบบใช้ข้อมูลนี้ตรวจสลิป">
            <ProfileSection />
          </Section>
          <Section id="notifications" title="การแจ้งเตือน">
            <NotificationsSection />
          </Section>
          <Section id="security" title="ความปลอดภัย">
            <h3 className="mb-3 font-display font-semibold text-ink">เปลี่ยนรหัสผ่าน</h3>
            <PasswordSection />
            <SessionsBlock />
          </Section>
          <SignOutBlock />
        </div>
      </div>
    </main>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="py-12 text-center"><Spinner /></div>}>
      <SettingsPageInner />
    </Suspense>
  );
}
