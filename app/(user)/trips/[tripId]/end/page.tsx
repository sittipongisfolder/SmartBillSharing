'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useState } from 'react';
import TransferLine from '@/components/trip/TransferLine';
import { Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { Leader } from '@/components/ui/Receipt';
import { ApiError, api, errorText } from '@/lib/client/api';
import { nameOf, totalOf, type TripView } from '@/lib/client/trip';
import { formatAmount } from '@/lib/money';

/** The maker's last look before the Summary: every Transfer, and every bill. */
export default function EndTripPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = use(params);
  const router = useRouter();
  const { toast } = useFeedback();
  // Read once, and again only when the figures moved: they must not change under the maker's finger.
  const [trip, setTrip] = useState<TripView | null>(null);
  const [error, setError] = useState('');
  const [moved, setMoved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    api<{ trip: TripView }>(`/api/trips/${tripId}`)
      .then(({ trip }) => {
        // Nothing to confirm here for anyone but the maker of an open trip.
        if (trip.status !== 'open' || trip.makerId !== trip.meId || trip.bills.length === 0) router.replace(`/trips/${tripId}`);
        else setTrip(trip);
      })
      .catch((e) => setError(errorText(e)));
  }, [router, tick, tripId]);

  if (!trip) {
    return <main className="mx-auto max-w-lg px-4 py-16 text-center">{error ? <p className="note note-error text-left">{error}</p> : <Spinner label="กำลังโหลดทริป" />}</main>;
  }

  const finish = async () => {
    setBusy(true);
    try {
      await api(`/api/trips/${tripId}/summary`, { method: 'POST', json: { transfers: trip.transfers.map(({ from, to, amount }) => ({ from, to, amount })) } });
      toast.ok('สรุปทริปแล้ว และแจ้งทุกคนแล้ว');
      router.replace(`/trips/${tripId}`);
    } catch (e) {
      const changed = e instanceof ApiError && (e.body as { changed?: boolean } | null)?.changed === true;
      if (changed) {
        setMoved(true);
        setTick((n) => n + 1);
        window.scrollTo({ top: 0 });
      } else {
        toast.error(errorText(e));
      }
      setBusy(false);
    }
  };

  const count = trip.transfers.length;
  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 pt-3">
      <Link href={`/trips/${tripId}`} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
        กลับไปที่ {trip.name}
      </Link>
      {moved ? (
        <p className="note note-warn" role="alert">
          มีบิลเปลี่ยนไประหว่างที่คุณตรวจ นี่คือยอดใหม่ กรุณาดูอีกครั้งก่อนสรุป
        </p>
      ) : null}
      <div>
        <h1 className="text-[1.625rem] font-bold leading-tight text-ink">{count === 0 ? 'ไม่มีใครต้องโอน' : `โอนกันแค่ ${count} ครั้ง`}</h1>
        <p className="mt-0.5 text-ink-soft">หักลบทุกบิลแล้ว{trip.withoutTrip > count ? ` จาก ${trip.withoutTrip} ครั้งถ้าจ่ายทีละบิล` : ''}</p>
      </div>
      <ul className="space-y-2.5" aria-label="รายการโอน">
        {trip.transfers.map((t) => (
          <li key={t._id} className="bg-paper px-5 py-4">
            <TransferLine from={nameOf(trip, t.from)} to={nameOf(trip, t.to)}>
              <span className="amount shrink-0 text-xl font-bold text-ink">{formatAmount(t.amount)}</span>
            </TransferLine>
          </li>
        ))}
      </ul>
      <section className="panel px-4 py-4" aria-labelledby="end-bills">
        <h2 id="end-bills" className="text-lg font-bold text-ink">
          ใส่บิลครบแล้วใช่ไหม
        </h2>
        <div className="mt-2 space-y-1">
          {trip.bills.map((bill) => (
            <Leader key={bill._id} label={`${bill.title} (${nameOf(trip, bill.ownerId)} จ่าย)`} amount={bill.total} />
          ))}
        </div>
        <hr className="perforation my-3" />
        <Leader label="รวมทั้งทริป" amount={totalOf(trip)} strong />
      </section>
      <p className="note note-warn">
        สรุปแล้วแก้บิลไม่ได้ {count > 0 ? 'เปิดกลับมาแก้ได้จนกว่าจะมีคนโอน' : 'และทริปจะจบทันทีเพราะไม่มีใครต้องโอน'} ทุกคนจะได้แจ้งเตือนทันที
      </p>
      <div className="space-y-2">
        <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void finish()}>
          {busy ? 'กำลังสรุป…' : 'สรุปทริปและแจ้งทุกคน'}
        </button>
        <Link href={`/trips/${tripId}`} className="btn btn-ghost btn-block">
          ยังไม่จบ กลับไปเพิ่มบิล
        </Link>
      </div>
    </main>
  );
}
