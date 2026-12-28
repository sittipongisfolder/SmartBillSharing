'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { Sheet } from '@/components/ui/Sheet';
import { api, errorText } from '@/lib/client/api';
import { formatAmount } from '@/lib/money';

type Joinable = { _id: string; title: string; total: number; why: string | null };

/** A new bill for the trip, or one of the person's own that is opened already. */
export default function AddBillSheet({ tripId, open, onClose, onChanged }: { tripId: string; open: boolean; onClose: () => void; onChanged: () => Promise<void> }) {
  const { toast } = useFeedback();
  const [bills, setBills] = useState<Joinable[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    if (!open) return;
    setFailed(false);
    api<{ bills: Joinable[] }>(`/api/trips/${tripId}/bills`)
      .then((data) => setBills(data.bills))
      .catch(() => setFailed(true));
  }, [open, tripId]);

  const join = async (bill: Joinable) => {
    setBusy(bill._id);
    try {
      await api(`/api/trips/${tripId}/bills`, { method: 'POST', json: { billId: bill._id } });
      toast.ok(`ใส่ ${bill.title} ในทริปแล้ว`);
      await onChanged();
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy('');
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="เพิ่มบิลที่ฉันจ่าย">
      <Link href={`/open-bill/new?trip=${tripId}`} className="btn btn-primary btn-block">
        สร้างบิลใหม่
      </Link>
      <h3 className="mt-6 font-bold text-ink">หรือใช้บิลที่เปิดไว้แล้ว</h3>
      {failed ? (
        <p className="note note-error mt-2">โหลดบิลไม่สำเร็จ ปิดแล้วเปิดใหม่อีกครั้ง</p>
      ) : bills === null ? (
        <Spinner />
      ) : bills.length === 0 ? (
        <p className="mt-1 text-ink-soft">ไม่มีบิลของคุณที่ยังค้างอยู่</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {bills.map((bill) => (
            <li key={bill._id} className="flex items-center gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink">{bill.title}</span>
                <span className="amount block text-sm text-ink-soft">{formatAmount(bill.total)}</span>
                {bill.why ? <span className="block text-sm text-owe">{bill.why}</span> : null}
              </span>
              {bill.why ? null : (
                <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== ''} onClick={() => void join(bill)}>
                  ใส่ในทริป
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
