'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import { Spinner } from '@/components/ui/Bits';
import ActivityList, { type ActivityRow } from '@/components/admin/ActivityList';
import Pager from '@/components/admin/Pager';
import { api, errorText } from '@/lib/client/api';
import { AUDIT_GROUPS } from '@/lib/auditLabels';

function ActivityInner() {
  const params = useSearchParams();
  const [group, setGroup] = useState(params.get('group') ?? '');
  const [actor, setActor] = useState(params.get('actor') ?? '');
  const [actorQuery, setActorQuery] = useState(params.get('actor') ?? '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: ActivityRow[]; total: number; limit: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = window.setTimeout(() => setActorQuery(actor.trim()), 300);
    return () => window.clearTimeout(t);
  }, [actor]);

  useEffect(() => setPage(1), [group, actorQuery, from, to]);

  const filters = useCallback(() => {
    const sp = new URLSearchParams();
    if (group) sp.set('group', group);
    if (actorQuery) sp.set('actor', actorQuery);
    if (from) sp.set('from', from);
    if (to) sp.set('to', to);
    return sp;
  }, [group, actorQuery, from, to]);

  const load = useCallback(async () => {
    const sp = filters();
    sp.set('page', String(page));
    sp.set('limit', '30');
    try {
      setData(await api(`/api/admin/activity?${sp}`));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [filters, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const exportHref = (() => {
    const sp = filters();
    sp.set('format', 'csv');
    return `/api/admin/activity?${sp}`;
  })();

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-ink">บันทึกการใช้งาน</h1>
          <p className="mt-1 text-ink-soft">ทุกการกระทำสำคัญในระบบ เก็บไว้ 1 ปี แก้หรือลบเองไม่ได้ เมื่อลบบัญชี อีเมล IP และชื่อของบัญชีนั้นจะถูกลบออกจากบันทึก ยกเว้นชื่อที่ผูกกับบัญชีไม่ได้ เช่น ในชื่อบิล</p>
        </div>
        <a href={exportHref} className="btn btn-quiet" download>
          <ArrowDownTrayIcon className="h-5 w-5" aria-hidden="true" />
          ดาวน์โหลด CSV
        </a>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className="label" htmlFor="act-group">
            ประเภท
          </label>
          <select id="act-group" className="field" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">ทั้งหมด</option>
            {AUDIT_GROUPS.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="act-actor">
            ผู้ใช้ที่เกี่ยวข้อง
          </label>
          <input
            id="act-actor"
            type="search"
            className="field"
            placeholder="อีเมล หรือรหัสผู้ใช้"
            value={actor}
            onChange={(e) => setActor(e.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor="act-from">
            ตั้งแต่วันที่
          </label>
          <input id="act-from" type="date" className="field" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="act-to">
            ถึงวันที่
          </label>
          <input id="act-to" type="date" className="field" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>

      {error ? <p className="note note-error mt-4">{error}</p> : null}

      <section className="panel mt-4 px-4 py-1">
        {!data ? (
          <div className="py-8 text-center">
            <Spinner />
          </div>
        ) : (
          <ActivityList rows={data.items} />
        )}
      </section>
      {data ? <Pager page={page} limit={data.limit} total={data.total} onPage={setPage} /> : null}
    </div>
  );
}

export default function AdminActivityPage() {
  return (
    <Suspense fallback={null}>
      <ActivityInner />
    </Suspense>
  );
}
