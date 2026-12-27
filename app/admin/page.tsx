'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Spinner } from '@/components/ui/Bits';
import ActivityList, { type ActivityRow } from '@/components/admin/ActivityList';
import { ServiceHealthBanner, ServiceHealthPanel, withQuotas, type QuotaView } from '@/components/admin/ServiceHealth';
import { api, errorText } from '@/lib/client/api';
import { formatAmount } from '@/lib/money';
import type { HealthAnswer } from '@/lib/serviceHealth';
import type { QuotaCheck } from '@/lib/serviceQuota';

type Overview = {
  stats: {
    totalUsers: number;
    newUsersWeek: number;
    suspendedUsers: number;
    lineLinked: number;
    publishedBills: number;
    draftBills: number;
    billsToday: number;
    openBills: number;
    paidBills: number;
    outstandingAmount: number;
    outstandingShares: number;
    attentionLastDay: number;
  };
  days: Array<{ date: string; bills: number; amount: number }>;
  recent: ActivityRow[];
};

const n = (value: number) => value.toLocaleString('th-TH');

function Figure({ label, value, note, href }: { label: string; value: string; note?: string; href?: string }) {
  const body = (
    <>
      <p className="text-sm text-ink-soft">{label}</p>
      <p className="amount mt-1 text-2xl font-bold text-ink">{value}</p>
      {note ? <p className="mt-0.5 text-sm text-ink-soft">{note}</p> : null}
    </>
  );
  return href ? (
    <Link href={href} className="panel block p-4 hover:border-ink-faint">
      {body}
    </Link>
  ) : (
    <div className="panel p-4">{body}</div>
  );
}

/** Bills per day for the last two weeks, as plain bars with the count on each. */
function DailyBars({ days }: { days: Overview['days'] }) {
  const max = Math.max(1, ...days.map((d) => d.bills));
  return (
    <figure>
      <div className="flex h-36 items-end gap-1.5" role="img" aria-label="จำนวนบิลที่เปิดในแต่ละวัน 14 วันล่าสุด">
        {days.map((d) => (
          <div key={d.date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
            <span className="amount text-[0.6875rem] text-ink-soft">{d.bills || ''}</span>
            <div
              className="w-full rounded-t bg-ink/80"
              style={{ height: `${(d.bills / max) * 100}%`, minHeight: d.bills ? 4 : 1 }}
              title={`${d.date}: ${d.bills} บิล, ${formatAmount(d.amount)} บาท`}
            />
          </div>
        ))}
      </div>
      <figcaption className="mt-2 flex justify-between text-xs text-ink-faint">
        <span>{days[0]?.date.slice(5)}</span>
        <span>วันนี้</span>
      </figcaption>
    </figure>
  );
}

/** The numbers of the overview, with what needs a look above them. */
function Figures({ stats: s }: { stats: Overview['stats'] }) {
  return (
    <>
      {s.attentionLastDay > 0 ? (
        <Link href="/admin/activity?group=security" className="note note-warn block">
          24 ชั่วโมงที่ผ่านมามี {n(s.attentionLastDay)} เหตุการณ์ที่ควรดู (เข้าสู่ระบบไม่สำเร็จ หรือสลิปไม่ผ่าน) ·{' '}
          <span className="font-semibold underline">ดูบันทึก</span>
        </Link>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure
          label="ผู้ใช้"
          value={n(s.totalUsers)}
          note={`ใหม่ 7 วัน ${n(s.newUsersWeek)} · เชื่อม LINE ${n(s.lineLinked)}`}
          href="/admin/users"
        />
        <Figure
          label="บิลที่ยังค้าง"
          value={n(s.openBills)}
          note={`จ่ายครบ ${n(s.paidBills)} · ฉบับร่าง ${n(s.draftBills)}`}
          href="/admin/bills?status=unpaid"
        />
        <Figure label="ยอดค้างทั้งระบบ" value={formatAmount(s.outstandingAmount)} note={`ค้างอยู่ ${n(s.outstandingShares)} รายการ`} />
        <Figure
          label="บัญชีที่ถูกระงับ"
          value={n(s.suspendedUsers)}
          note={`บิลวันนี้ ${n(s.billsToday)}`}
          href="/admin/users?state=suspended"
        />
      </div>
    </>
  );
}

function BillsAndActivity({ data }: { data: Overview }) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <section className="panel p-4" aria-labelledby="days-title">
        <h2 id="days-title" className="font-bold text-ink">
          บิลที่เปิด 14 วันล่าสุด
        </h2>
        <div className="mt-3">
          <DailyBars days={data.days} />
        </div>
      </section>
      <section className="panel px-4 py-3" aria-labelledby="recent-title">
        <div className="flex items-baseline justify-between">
          <h2 id="recent-title" className="font-bold text-ink">
            กิจกรรมล่าสุด
          </h2>
          <Link href="/admin/activity" className="touch-target text-sm font-semibold text-ink-soft underline underline-offset-4">
            ดูทั้งหมด
          </Link>
        </div>
        <ActivityList rows={data.recent} compact />
      </section>
    </div>
  );
}

export default function AdminOverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [health, setHealth] = useState<HealthAnswer | null>(null);
  const [healthError, setHealthError] = useState('');
  const [healthBusy, setHealthBusy] = useState(false);
  const [quota, setQuota] = useState<QuotaView>({ busy: false, error: '', checks: null });

  const load = useCallback(async () => {
    try {
      setData(await api<Overview>('/api/admin/overview'));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  // Read apart from the figures: neither waits for the other or hides it.
  const loadHealth = useCallback(async () => {
    setHealthBusy(true);
    try {
      setHealth(await api<HealthAnswer>('/api/admin/service-health'));
      setHealthError('');
    } catch (e) {
      setHealthError(errorText(e));
    } finally {
      setHealthBusy(false);
    }
  }, []);

  const checkQuota = useCallback(async () => {
    setQuota((q) => ({ ...q, busy: true, error: '' }));
    try {
      const { checks } = await api<{ checks: QuotaCheck[] }>('/api/admin/service-health/quota', { method: 'POST' });
      setHealth((h) => h && withQuotas(h, checks));
      setQuota({ busy: false, error: '', checks });
    } catch (e) {
      setQuota((q) => ({ ...q, busy: false, error: errorText(e) }));
    }
  }, []);

  useEffect(() => {
    void load();
    void loadHealth();
  }, [load, loadHealth]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-ink">ภาพรวม</h1>
        {/* On the page from the first render and empty until the services are read,
            so a screen reader hears the banner when it comes. */}
        <div role="status" className="[&>*]:mt-4">
          <ServiceHealthBanner health={health} />
        </div>
      </div>

      {error ? (
        <div className="note note-error">
          {error}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>
            ลองอีกครั้ง
          </button>
        </div>
      ) : data ? (
        <Figures stats={data.stats} />
      ) : (
        <div className="py-12 text-center">
          <Spinner />
        </div>
      )}

      <ServiceHealthPanel
        health={health}
        error={healthError}
        busy={healthBusy}
        onRetry={() => void loadHealth()}
        quota={quota}
        onCheckQuota={() => void checkQuota()}
      />

      {data && !error ? <BillsAndActivity data={data} /> : null}
    </div>
  );
}
