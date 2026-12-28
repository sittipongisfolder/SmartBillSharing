'use client';
/* eslint-disable @next/next/no-img-element */

import Link from 'next/link';
import { useState } from 'react';
import { Leader, MoneyLines } from '@/components/ui/Receipt';
import { useFeedback } from '@/components/ui/Feedback';
import { Sheet } from '@/components/ui/Sheet';
import { rowsBeforeTotal } from '@/lib/chargeView';
import { api, errorText } from '@/lib/client/api';
import { nameOf, type TripBill, type TripView } from '@/lib/client/trip';
import { formatThaiDate } from '@/lib/dates';

/** One bill of the trip, open to everyone on it. Its Owner goes on from here to edit it or take it out. */
export default function TripBillSheet({ trip, bill, onClose, onChanged }: { trip: TripView; bill: TripBill | null; onClose: () => void; onChanged: () => Promise<void> }) {
  const { toast, confirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  const canChange = bill?.ownerId === trip.meId && trip.status === 'open';

  const takeOut = async (out: TripBill) => {
    if (!(await confirm({ title: `เอา "${out.title}" ออกจากทริป?`, body: 'บิลยังอยู่ แต่ทุกคนต้องจ่ายบิลนี้แยกต่างหาก', confirmText: 'เอาออกจากทริป' }))) return;
    setBusy(true);
    try {
      await api(`/api/trips/${trip._id}/bills`, { method: 'DELETE', json: { billId: out._id } });
      toast.ok('เอาออกจากทริปแล้ว');
      await onChanged();
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={bill !== null} onClose={onClose} title={bill?.title ?? ''}>
      {bill ? (
        <>
          <p className="text-sm text-ink-soft">
            {nameOf(trip, bill.ownerId)} จ่าย · {formatThaiDate(bill.createdAt)}
          </p>
          <div className="mt-3 space-y-1">
            {bill.items.map((item, i) => (
              <Leader key={i} label={item.name} amount={item.price} />
            ))}
            <MoneyLines rows={rowsBeforeTotal({ items: bill.items, chargeLines: bill.chargeLines, totalPrice: bill.total })} />
          </div>
          <hr className="perforation my-3" />
          <Leader label="รวม" amount={bill.total} strong />
          <h3 className="mt-5 font-bold text-ink">ส่วนของแต่ละคน</h3>
          <div className="mt-1 space-y-1">
            {bill.shares.map((s) => (
              <Leader key={s.userId} label={nameOf(trip, s.userId)} amount={s.amount} />
            ))}
          </div>
          {bill.receiptImageUrl ? <img src={bill.receiptImageUrl} alt={`ใบเสร็จของ ${bill.title}`} className="mx-auto mt-5 max-h-[60dvh] rounded-lg" /> : null}
          {canChange ? (
            <div className="mt-5 flex flex-wrap gap-2">
              <Link href={`/history?billId=${bill._id}`} className="btn btn-quiet">
                แก้หรือลบบิล
              </Link>
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void takeOut(bill)}>
                เอาออกจากทริป
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}
