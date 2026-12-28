'use client';

import Image from 'next/image';
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import QRCode from 'qrcode';
import { ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import BankPicker from '@/components/BankPicker';
import { Avatar, Spinner, TextField } from '@/components/ui/Bits';
import { PasswordSection, SessionsBlock } from '@/components/account/SecurityBlocks';
import EmailVerificationBanner from '@/components/account/EmailVerificationBanner';
import AccountChecklist, { announceAccountChanged } from '@/components/AccountChecklist';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { announceSignOut } from '@/lib/client/sessionEnd';
import { formatThaiDateTime } from '@/lib/dates';
import { isDirty } from '@/lib/client/unsavedGuard';
import { useUnsavedGuard } from '@/lib/client/useUnsavedGuard';

const LINE_OA_ID = '@610buebz';
const LINE_ADD_FRIEND_URL = `https://line.me/R/ti/p/${LINE_OA_ID}`;

const onlyDigits = (s: string) => s.replace(/\D/g, '');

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
  const [accountName, setAccountName] = useState('');
  const [promptPay, setPromptPay] = useState('');
  const [errors, setErrors] = useState<{ name?: string; account?: string; promptPay?: string }>({});
  // What the server holds; the form is "changed" when it differs from this.
  const [saved, setSaved] = useState<{ name: string; bank: string; account: string; accountName: string; promptPay: string } | null>(null);
  useUnsavedGuard(saved !== null && isDirty(saved, { name, bank, account, accountName, promptPay }));

  useEffect(() => {
    api<{ profile: { name: string; email: string; bank: string; bankAccountNumber: string; bankAccountName?: string; promptPayPhone?: string } }>(
      '/api/account/profile',
    )
      .then(({ profile }) => {
        setName(profile.name ?? '');
        setEmail(profile.email ?? '');
        setBank(profile.bank ?? '');
        setAccount(profile.bankAccountNumber ?? '');
        setAccountName(profile.bankAccountName ?? '');
        setPromptPay(profile.promptPayPhone ?? '');
        setSaved({
          name: profile.name ?? '',
          bank: profile.bank ?? '',
          account: profile.bankAccountNumber ?? '',
          accountName: profile.bankAccountName ?? '',
          promptPay: profile.promptPayPhone ?? '',
        });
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
        json: { name: name.trim(), bank, bankAccountNumber: account, bankAccountName: accountName.trim(), promptPayPhone: promptPay },
      });
      setSaved({ name: name.trim(), bank, account, accountName: accountName.trim(), promptPay });
      setName(name.trim());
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
        label="ชื่อบัญชี (ไม่บังคับ)"
        autoComplete="off"
        maxLength={100}
        value={accountName}
        onChange={(e) => setAccountName(e.target.value)}
        hint="พิมพ์ตามที่ธนาคารแสดง ไทยหรืออังกฤษก็ได้ ถ้าใส่ ระบบจะไม่รับสลิปที่โอนไปชื่ออื่น เพื่อนจะไม่เห็นชื่อนี้"
      />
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

type LineStatus = { linked: boolean; linkedAt: string | null };

/** `on` is null while the saved value is being read. */
function Switch({ on, labelledBy, busy, onChange }: { on: boolean | null; labelledBy: string; busy: boolean; onChange: (value: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on ?? false}
      aria-labelledby={labelledBy}
      disabled={on === null || busy}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors ${on ? 'bg-ink' : 'bg-line'} disabled:opacity-50`}
    >
      <span className={`inline-block h-6 w-6 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-7' : 'translate-x-1'}`} />
    </button>
  );
}

function NotificationsSection() {
  const { toast, confirm } = useFeedback();
  const [status, setStatus] = useState<LineStatus | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [daily, setDaily] = useState<boolean | null>(null);
  const [savingDaily, setSavingDaily] = useState(false);
  const [reminders, setReminders] = useState<boolean | null>(null);
  const [savingReminders, setSavingReminders] = useState(false);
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
    api<{ settings: { dailySummaryEnabled?: boolean; remindersEnabled?: boolean } }>('/api/notifications/settings')
      .then((d) => {
        setDaily(d.settings.dailySummaryEnabled ?? true);
        setReminders(d.settings.remindersEnabled ?? true);
      })
      .catch(() => {
        setDaily(true);
        setReminders(true);
      });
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

  const saveReminders = async (value: boolean) => {
    setReminders(value);
    setSavingReminders(true);
    try {
      await api('/api/notifications/settings', { method: 'PATCH', json: { remindersEnabled: value } });
      toast.ok(value ? 'เปิดรับการทวงแล้ว' : 'ปิดรับการทวงแล้ว');
    } catch (e) {
      setReminders(!value);
      toast.error(errorText(e));
    } finally {
      setSavingReminders(false);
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
              <a href={LINE_ADD_FRIEND_URL} target="_blank" rel="noreferrer" className="touch-target mt-2 text-sm font-semibold text-ink underline">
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
          <Switch on={daily} labelledBy="daily-label" busy={savingDaily} onChange={(value) => void setDailySummary(value)} />
        </div>
      </div>

      <div className="border-t border-line-soft pt-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 id="remind-label" className="font-display font-semibold text-ink">
              รับการทวงจากเจ้าของบิล
            </h3>
            <p className="mt-1 text-ink-soft">เจ้าของบิลที่คุณยังค้างกดทวงได้บิลละครั้งต่อวัน ถ้าปิด เจ้าของบิลจะเห็นว่าคุณปิดรับการทวงไว้</p>
          </div>
          <Switch on={reminders} labelledBy="remind-label" busy={savingReminders} onChange={(value) => void saveReminders(value)} />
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

/** Kept apart from everything else on the page, as a way out rather than a setting. */
function SignOutBlock() {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-line px-4 py-3">
      <p className="text-ink-soft">ออกจากระบบที่เครื่องนี้</p>
      <button type="button" className="btn btn-danger btn-sm" onClick={() => {
          announceSignOut();
          void signOut({ callbackUrl: '/login' });
        }}>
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
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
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
          <EmailVerificationBanner />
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
