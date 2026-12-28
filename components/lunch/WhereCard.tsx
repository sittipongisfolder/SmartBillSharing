'use client';

import { useState } from 'react';
import { findArea, locate, NEARBY_ERROR_TEXT, NearbyError, type Where } from '@/lib/client/lunch/nearby';

/** Asks where to look for shops: the device's position, the last point, or a typed area. */
export default function WhereCard({ last, onWhere, onCancel }: { last: Where | null; onWhere: (where: Where) => void; onCancel?: () => void }) {
  const [area, setArea] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const find = async (ask: () => Promise<Where>) => {
    setBusy(true);
    setProblem('');
    try {
      onWhere(await ask());
    } catch (e) {
      setProblem(NEARBY_ERROR_TEXT[e instanceof NearbyError ? e.kind : 'failed']);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="note note-warn space-y-2.5" aria-labelledby="where-title">
      <h2 id="where-title" className="font-display text-[1.0625rem] font-bold text-ink">
        หาร้านจากตรงไหน
      </h2>
      <p className="text-[0.9375rem]">แอปไม่เก็บตำแหน่งของคุณไว้ จุดล่าสุดจำไว้ในเครื่องนี้เท่านั้น</p>
      <button type="button" className="btn btn-block bg-ink text-white hover:bg-ink/90" disabled={busy} onClick={() => void find(locate)}>
        ใช้ตำแหน่งตอนนี้
      </button>
      {last ? (
        <button type="button" className="btn btn-quiet btn-block" disabled={busy} onClick={() => onWhere(last)}>
          <span className="truncate">ใช้จุดล่าสุด: {last.label || 'ที่ค้นครั้งก่อน'}</span>
        </button>
      ) : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void find(() => findArea(area));
        }}
      >
        <label htmlFor="lunch-area" className="label">
          หรือพิมพ์ย่าน
        </label>
        <div className="flex gap-2">
          <input id="lunch-area" className="field min-w-0 flex-1" maxLength={100} placeholder="เช่น สีลม, อารีย์" value={area} onChange={(e) => setArea(e.target.value)} />
          <button type="submit" className="btn btn-quiet" disabled={busy || !area.trim()}>
            {busy ? 'กำลังหา…' : 'ค้นหา'}
          </button>
        </div>
      </form>
      {problem ? (
        <p className="text-sm font-semibold text-owe" role="alert">
          {problem}
        </p>
      ) : null}
      {onCancel ? (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          ยกเลิก
        </button>
      ) : null}
    </section>
  );
}
