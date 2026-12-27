'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { Avatar, Spinner } from '@/components/ui/Bits';
import Pager from '@/components/admin/Pager';
import { api, errorText } from '@/lib/client/api';
import { formatThaiDate } from '@/lib/dates';
import { formatAmount } from '@/lib/money';

type Row = {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  createdAt: string | null;
  suspended: boolean;
  lineLinked: boolean;
  bills: number;
  billTotal: number;
};

function UsersInner() {
  const params = useSearchParams();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [state, setState] = useState(params.get('state') ?? '');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: Row[]; total: number; limit: number } | null>(null);
  const [error, setError] = useState('');

  // The search waits for a pause in typing.
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(q.trim()), 300);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => setPage(1), [query, role, state]);

  const load = useCallback(async () => {
    const sp = new URLSearchParams({ page: String(page), limit: '20' });
    if (query) sp.set('q', query);
    if (role) sp.set('role', role);
    if (state) sp.set('state', state);
    try {
      setData(await api(`/api/admin/users?${sp}`));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [page, query, role, state]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="text-2xl font-bold text-ink">ผู้ใช้</h1>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <label htmlFor="user-search" className="sr-only">
            ค้นหาผู้ใช้
          </label>
          <MagnifyingGlassIcon
            className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint"
            aria-hidden="true"
          />
          <input
            id="user-search"
            type="search"
            className="field pl-10"
            placeholder="ชื่อหรืออีเมล"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <label className="sr-only" htmlFor="user-role">
          สิทธิ์
        </label>
        <select id="user-role" className="field sm:w-40" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="">ทุกสิทธิ์</option>
          <option value="user">ผู้ใช้ทั่วไป</option>
          <option value="admin">ผู้ดูแลระบบ</option>
        </select>
        <label className="sr-only" htmlFor="user-state">
          สถานะ
        </label>
        <select id="user-state" className="field sm:w-40" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">ทุกสถานะ</option>
          <option value="active">ใช้งานได้</option>
          <option value="suspended">ถูกระงับ</option>
        </select>
      </div>

      {error ? <p className="note note-error mt-4">{error}</p> : null}

      <section className="panel mt-4 px-4 py-1">
        {!data ? (
          <div className="py-8 text-center">
            <Spinner />
          </div>
        ) : data.items.length === 0 ? (
          <p className="py-8 text-center text-ink-soft">ไม่พบผู้ใช้ที่ตรงกับตัวกรอง</p>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.items.map((u) => (
              <li key={u.id}>
                <Link href={`/admin/users/${u.id}`} className="flex items-center gap-3 py-3">
                  <Avatar name={u.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-ink">
                      {u.name}
                      {u.role === 'admin' ? (
                        <span className="ml-2 rounded bg-ink px-1.5 py-0.5 text-xs font-semibold text-white">ผู้ดูแล</span>
                      ) : null}
                      {u.suspended ? (
                        <span className="ml-2 rounded bg-owe-wash px-1.5 py-0.5 text-xs font-semibold text-owe">ถูกระงับ</span>
                      ) : null}
                    </p>
                    <p className="truncate text-sm text-ink-soft">
                      {u.email} · สมัคร {formatThaiDate(u.createdAt)}
                      {u.lineLinked ? ' · LINE' : ''}
                    </p>
                  </div>
                  <div className="hidden shrink-0 text-right sm:block">
                    <p className="amount font-semibold text-ink">{u.bills.toLocaleString('th-TH')} บิล</p>
                    <p className="amount text-sm text-ink-soft">{formatAmount(u.billTotal)}</p>
                  </div>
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

export default function AdminUsersPage() {
  return (
    <Suspense fallback={null}>
      <UsersInner />
    </Suspense>
  );
}
