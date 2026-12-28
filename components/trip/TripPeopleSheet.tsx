'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import FriendPicker from '@/components/trip/FriendPicker';
import { Avatar, TextField } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { Sheet } from '@/components/ui/Sheet';
import { api, errorText } from '@/lib/client/api';
import type { TripView } from '@/lib/client/trip';

/** Who is on the trip. Its maker adds, removes, renames and deletes; everybody else can leave. */
export default function TripPeopleSheet({ trip, open, onClose, onChanged }: { trip: TripView; open: boolean; onClose: () => void; onChanged: () => Promise<void> }) {
  const router = useRouter();
  const { toast, confirm } = useFeedback();
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState(trip.name);
  const [busy, setBusy] = useState(false);
  const isMaker = trip.makerId === trip.meId;
  const onABill = new Set(trip.bills.flatMap((b) => [b.ownerId, ...b.shares.map((s) => s.userId)]));

  const change = async (json: object, done: string, after: () => unknown = onChanged) => {
    setBusy(true);
    try {
      await api(`/api/trips/${trip._id}`, { method: 'PATCH', json });
      toast.ok(done);
      await after();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    if (await confirm({ title: `ออกจากทริป "${trip.name}"?`, body: 'กลับเข้ามาได้เมื่อคนสร้างทริปเพิ่มคุณอีกครั้ง', confirmText: 'ออกจากทริป', danger: true })) {
      await change({ remove: trip.meId }, 'ออกจากทริปแล้ว', () => router.push('/history?tab=trips'));
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: `ลบทริป "${trip.name}"?`, body: 'ทริปที่ลบแล้วเรียกคืนไม่ได้', confirmText: 'ลบทริป', danger: true }))) return;
    setBusy(true);
    try {
      await api(`/api/trips/${trip._id}`, { method: 'DELETE' });
      toast.ok('ลบทริปแล้ว');
      router.push('/history?tab=trips');
    } catch (e) {
      toast.error(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title={isMaker ? 'จัดการทริป' : 'คนในทริป'}>
      <ul className="divide-y divide-line-soft">
        {trip.people.map((p) => (
          <li key={p.userId} className="flex min-h-14 items-center gap-3">
            <Avatar name={p.name} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-ink">{p.name}</span>
              {p.userId === trip.makerId ? <span className="block text-sm text-ink-soft">คนสร้างทริป</span> : null}
            </span>
            {isMaker && p.userId !== trip.makerId ? (
              onABill.has(p.userId) ? (
                <span className="text-sm text-ink-soft">อยู่ในบิลแล้ว</span>
              ) : (
                <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void change({ remove: p.userId }, `เอา ${p.name} ออกแล้ว`)}>
                  เอาออก
                </button>
              )
            ) : null}
          </li>
        ))}
      </ul>

      {isMaker ? (
        <>
          <h3 className="mt-6 font-bold text-ink">เพิ่มเพื่อน</h3>
          <FriendPicker picked={picked} onChange={setPicked} hidden={trip.people.map((p) => p.userId)} />
          {picked.length > 0 ? (
            <button
              type="button"
              className="btn btn-primary btn-block mt-3"
              disabled={busy}
              onClick={() => void change({ add: picked }, 'เพิ่มแล้ว และแจ้งเตือนให้แล้ว').then(() => setPicked([]))}
            >
              เพิ่ม {picked.length} คนเข้าทริป
            </button>
          ) : null}

          <div className="mt-6 flex items-end gap-2">
            <TextField className="flex-1" label="ชื่อทริป" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            <button type="button" className="btn btn-quiet" disabled={busy || !name.trim() || name.trim() === trip.name} onClick={() => void change({ name }, 'เปลี่ยนชื่อแล้ว')}>
              บันทึก
            </button>
          </div>
          {trip.bills.length === 0 ? (
            <button type="button" className="btn btn-danger mt-6" disabled={busy} onClick={() => void remove()}>
              ลบทริป
            </button>
          ) : (
            <p className="hint mt-6">ลบทริปได้เมื่อไม่มีบิลอยู่ในทริป</p>
          )}
        </>
      ) : onABill.has(trip.meId) ? (
        <p className="hint mt-4">คุณอยู่ในบิลของทริปแล้ว จึงออกจากทริปไม่ได้</p>
      ) : (
        <button type="button" className="btn btn-danger mt-4" disabled={busy} onClick={() => void leave()}>
          ออกจากทริป
        </button>
      )}
    </Sheet>
  );
}
