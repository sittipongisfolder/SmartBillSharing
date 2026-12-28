'use client';

import { useState } from 'react';
import { useFeedback } from '@/components/ui/Feedback';
import { Sheet } from '@/components/ui/Sheet';
import { api, errorText } from '@/lib/client/api';
import { statsText, type Shop, type ShopStats } from '@/lib/lunch/pick';

/** The person's own shops: the ones the map does not know. They are always in the pool. */
export default function OwnPlacesSheet({ open, onClose, places, stats, onChanged }: { open: boolean; onClose: () => void; places: Shop[]; stats: Record<string, ShopStats>; onChanged: () => Promise<void> }) {
  const { toast } = useFeedback();
  const [name, setName] = useState('');
  const [mapUrl, setMapUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const change = async (run: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await run();
      toast.ok(done);
      await onChanged();
      return true;
    } catch (e) {
      toast.error(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (await change(() => api('/api/lunch/places', { method: 'POST', json: { name, mapUrl } }), `เพิ่ม ${name.trim()} แล้ว`)) {
      setName('');
      setMapUrl('');
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="ร้านของเรา">
      <p className="text-sm text-ink-soft">ร้านที่แผนที่ไม่มี เพิ่มเองได้ และอยู่ในวงสุ่มเสมอ มีแค่คุณที่เห็นรายการนี้</p>
      {places.length > 0 ? (
        <ul className="divide-y divide-line-soft">
          {places.map((place) => (
            <li key={place.key} className="flex min-h-14 items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="block truncate font-semibold text-ink">{place.name}</span>
                <span className="block text-sm text-ink-soft">{statsText(stats[place.key])}</span>
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm shrink-0"
                disabled={busy}
                aria-label={`เอา ${place.name} ออก`}
                onClick={() => void change(() => api(`/api/lunch/places/${place.key.slice(4)}`, { method: 'DELETE' }), `เอา ${place.name} ออกแล้ว`)}
              >
                เอาออก
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="mt-4 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label htmlFor="own-shop" className="label">
          เพิ่มร้าน
        </label>
        <input id="own-shop" className="field" maxLength={80} placeholder="ชื่อร้าน" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="field" type="url" maxLength={2000} aria-label="ลิงก์ Google Maps ของร้าน" placeholder="วางลิงก์ Google Maps (ไม่ใส่ก็ได้)" value={mapUrl} onChange={(e) => setMapUrl(e.target.value)} />
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !name.trim()}>
          เพิ่มร้านนี้
        </button>
      </form>
    </Sheet>
  );
}
