'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { Spinner } from '@/components/ui/Bits';
import { BillStamp } from '@/components/ui/Receipt';
import Pager from '@/components/admin/Pager';
import { api, errorText } from '@/lib/client/api';
import { formatThaiDate } from '@/lib/dates';
import { SPLIT_TYPE_ORDER, splitTypeLabel } from '@/lib/labels';
import { formatAmount } from '@/lib/money';

type Row = {
  id: string;
  title: string;
  total: number | null;
  splitType: string | null;
  status: string | null;
  stage: 'draft' | 'active';
  people: number;
  owner: { id: string; name: string | null; email: string | null } | null;
  createdAt: string | null;
};

function BillsInner() {
  const params = useSearchParams();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(params.get('status') ?? '');
  const [splitType, setSplitType] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: Row[]; total: number; limit: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = window.setTimeout(() => setQuery(q.trim()), 300);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => setPage(1), [query, status, splitType]);

  const load = useCallback(async () => {
    const sp = new URLSearchParams({ page: String(page), limit: '20' });
    if (query) sp.set('q', query);
    if (status) sp.set('status', status);
    if (splitType) sp.set('splitType', splitType);
    try {
      setData(await api(`/api/admin/bills?${sp}`));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [page, query, status, splitType]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="text-2xl font-bold text-ink">บิล</h1>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <label htmlFor="bill-search" className="sr-only">
            ค้นหาบิล
          </label>
          <MagnifyingGlassIcon
            className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint"
            aria-hidden="true"
          />
          <input
            id="bill-search"
            type="search"
            className="field pl-10"
            placeholder="ชื่อบิล ชื่อหรืออีเมลเจ้าของ"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <label className="sr-only" htmlFor="bill-status">
          สถานะ
        </label>
        <select id="bill-status" className="field sm:w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">ทุกสถานะ</option>
          <option value="unpaid">ยังไม่มีใครจ่าย</option>
          <option value="pending">จ่ายบางส่วน</option>
          <option value="paid">จ่ายครบแล้ว</option>
          <option value="draft">ฉบับร่าง</option>
        </select>
        <label className="sr-only" htmlFor="bill-split">
          วิธีหาร
        </label>
        <select id="bill-split" className="field sm:w-44" value={splitType} onChange={(e) => setSplitType(e.target.value)}>
          <option value="">ทุกวิธีหาร</option>
          {SPLIT_TYPE_ORDER.map((type) => (
            <option key={type} value={type}>
              {splitTypeLabel(type)}
            </option>
          ))}
        </select>
      </div>

      {error ? <p className="note note-error mt-4">{error}</p> : null}

      <section className="panel mt-4 px-4 py-1">
        {!data ? (
          <div className="py-8 text-center">
            <Spinner />
          </div>
        ) : data.items.length === 0 ? (
          <p className="py-8 text-center text-ink-soft">ไม่พบบิลที่ตรงกับตัวกรอง</p>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.items.map((b) => (
              <li key={b.id}>
                <Link href={`/admin/bills/${b.id}`} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-ink">{b.title}</p>
                    <p className="truncate text-sm text-ink-soft">
                      {b.owner?.name ?? 'ไม่พบเจ้าของ'} · {splitTypeLabel(b.splitType)} · {b.people} คน ·{' '}
                      {formatThaiDate(b.createdAt)}
                    </p>
                  </div>
                  <span className="amount shrink-0 font-semibold text-ink">{formatAmount(b.total ?? 0)}</span>
                  <span className="hidden shrink-0 sm:inline">
                    <BillStamp status={b.status ?? undefined} stage={b.stage} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {data ? <Pager page={page} limit={data.limit} total={data.total} onPage={setPage} /> : null}
    </div>
  );
}

export default function AdminBillsPage() {
  return (
    <Suspense fallback={null}>
      <BillsInner />
    </Suspense>
  );
}
