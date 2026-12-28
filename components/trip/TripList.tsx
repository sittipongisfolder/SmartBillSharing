'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import FriendPicker from '@/components/trip/FriendPicker';
import { Spinner, TextField } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { Sheet } from '@/components/ui/Sheet';
import { api, errorText } from '@/lib/client/api';
import { netText, TRIP_STATUS_TEXT, type TripRow } from '@/lib/client/trip';
import { addSatang, formatAmount, fromSatang, toSatang } from '@/lib/money';

/** The reader's own money on a trip: running while it is open, then what is still to be sent or received. */
function MyMoney({ trip }: { trip: TripRow }) {
  const waiting = trip.transfers.filter((t) => t.status === 'unpaid');
  const sends = waiting.some((t) => t.sends);
  const net = trip.status === 'open' ? trip.net : (sends ? -1 : 1) * fromSatang(addSatang(...waiting.map((t) => toSatang(t.amount))));
  if (trip.status === 'closed') return <span className="font-semibold text-paid">โอนครบแล้ว</span>;
  if (net === 0) return <span className="text-sm text-ink-soft">{trip.status === 'open' ? netText(0) : 'คุณโอนครบแล้ว'}</span>;
  const text = trip.status === 'open' ? (net > 0 ? 'จะได้คืน' : 'จะต้องโอน') : sends ? (waiting.length === 1 ? `ต้องโอนให้ ${waiting[0].otherName}` : `ต้องโอน ${waiting.length} คน`) : 'รอรับเงิน';
  return (
    <>
      <span className="block max-w-36 truncate text-sm text-ink-soft">{text}</span>
      <span className={`amount block text-lg font-bold ${net > 0 ? 'text-paid' : 'text-owe'}`}>{formatAmount(Math.abs(net))}</span>
    </>
  );
}

function NewTripSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [name, setName] = useState('');
  const [people, setPeople] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      const { tripId } = await api<{ tripId: string }>('/api/trips', { method: 'POST', json: { name, people } });
      router.push(`/trips/${tripId}`);
    } catch (e) {
      toast.error(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="เริ่มทริปใหม่"
      footer={
        <button type="button" className="btn btn-primary btn-block" disabled={busy || !name.trim()} onClick={() => void create()}>
          {busy ? 'กำลังสร้าง…' : 'สร้างทริป'}
        </button>
      }
    >
      <TextField label="ชื่อทริป" placeholder="เช่น เขาใหญ่ 3 วัน" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      <h3 className="mt-5 font-bold text-ink">ใครไปบ้าง</h3>
      <p className="text-sm text-ink-soft">เพิ่มทีหลังได้ คนที่เพิ่มจะได้แจ้งเตือน</p>
      <FriendPicker picked={people} onChange={setPeople} />
    </Sheet>
  );
}

/** The ทริป tab of the bills page. */
export default function TripList() {
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setTrips((await api<{ trips: TripRow[] }>('/api/trips')).trips);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="max-w-2xl">
      {failed ? (
        <div className="note note-error mb-4">
          โหลดทริปไม่สำเร็จ{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>
            ลองอีกครั้ง
          </button>
        </div>
      ) : trips === null ? (
        <div className="py-12 text-center">
          <Spinner label="กำลังโหลดทริป" />
        </div>
      ) : (
        <ul className="space-y-3">
          {trips.map((trip) => (
            <li key={trip._id}>
              <Link href={`/trips/${trip._id}`} className="panel flex items-center justify-between gap-3 px-4 py-3.5 hover:border-ink-faint">
                <span className="min-w-0">
                  <span className="block truncate font-display text-lg font-bold text-ink">{trip.name}</span>
                  <span className="block text-sm text-ink-soft">
                    {trip.people} คน · {trip.bills} บิล{trip.status === 'closed' ? '' : ` · ${TRIP_STATUS_TEXT[trip.status]}`}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <MyMoney trip={trip} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn btn-primary btn-block mt-4" onClick={() => setAdding(true)}>
        เริ่มทริปใหม่
      </button>
      <p className="mt-3 text-ink-soft">รวมหลายบิลของกลุ่มเดียวกัน แล้วหักลบให้โอนกันน้อยครั้งที่สุดตอนจบ</p>
      <NewTripSheet open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
