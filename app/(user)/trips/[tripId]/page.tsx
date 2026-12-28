'use client';
/* eslint-disable @next/next/no-img-element */

import Link from 'next/link';
import { use, useState } from 'react';
import RemindButton from '@/components/RemindButton';
import AddBillSheet from '@/components/trip/AddBillSheet';
import TransferLine from '@/components/trip/TransferLine';
import TripBillSheet from '@/components/trip/TripBillSheet';
import TripHeader from '@/components/trip/TripHeader';
import TripPeopleSheet from '@/components/trip/TripPeopleSheet';
import { Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { Leader, Receipt } from '@/components/ui/Receipt';
import { Sheet } from '@/components/ui/Sheet';
import { api, errorText } from '@/lib/client/api';
import { nameOf, nettedOwners, netRows, netText, totalOf, type TripBill, type TripTransferView, type TripView } from '@/lib/client/trip';
import { useTrip } from '@/lib/client/useTrip';
import { formatThaiDate, formatThaiDateTime } from '@/lib/dates';
import { formatAmount } from '@/lib/money';

const tone = (net: number) => (net > 0 ? 'text-paid' : net < 0 ? 'text-owe' : 'text-ink-soft');
const signed = (net: number) => `${net > 0 ? '+' : net < 0 ? '−' : ''}${formatAmount(Math.abs(net))}`;

function MoneyTable({ trip }: { trip: TripView }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-ink-soft">
          <th className="py-1 text-left font-normal">คน</th>
          <th className="py-1 pl-2 text-right font-normal">จ่ายไป</th>
          <th className="py-1 pl-2 text-right font-normal">ส่วนตัวเอง</th>
          <th className="py-1 pl-2 text-right font-normal">สุทธิ</th>
        </tr>
      </thead>
      <tbody>
        {trip.money.map((m) => (
          <tr key={m.userId}>
            <th className="max-w-24 truncate py-1 text-left font-semibold text-ink">{nameOf(trip, m.userId)}</th>
            <td className="amount py-1 pl-2 text-right">{formatAmount(m.paid)}</td>
            <td className="amount py-1 pl-2 text-right">{formatAmount(m.share)}</td>
            <td className={`amount py-1 pl-2 text-right font-semibold ${tone(m.net)}`}>{signed(m.net)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function BillList({ trip, onOpen }: { trip: TripView; onOpen: (bill: TripBill) => void }) {
  return (
    <section className="panel px-4 pb-1 pt-3" aria-labelledby="trip-bills">
      <h2 id="trip-bills" className="text-lg font-bold text-ink">
        บิลในทริป
      </h2>
      {trip.bills.length === 0 ? (
        <p className="py-4 text-ink-soft">ยังไม่มีบิล ใครจ่ายอะไรไป ให้คนนั้นเพิ่มบิลของตัวเอง</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {trip.bills.map((bill) => (
            <li key={bill._id}>
              <button type="button" onClick={() => onOpen(bill)} className="flex min-h-[3.75rem] w-full items-center justify-between gap-3 text-left">
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-ink">{bill.title}</span>
                  <span className="block truncate text-sm text-ink-soft">
                    {nameOf(trip, bill.ownerId)} จ่าย · หาร {bill.shares.length} คน
                  </span>
                </span>
                <span className="amount shrink-0 font-semibold text-ink">{formatAmount(bill.total)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Bill by bill, how the reader's sum came about, and why it may go to somebody who paid for none of it. */
function WhereFrom({ trip }: { trip: TripView }) {
  const net = trip.money.find((m) => m.userId === trip.meId)?.net ?? 0;
  const rows = netRows(trip, trip.meId);
  if (rows.length === 0) return null;
  // Said to those who send money: a person who gets some back does not expect to pay anybody.
  const netted = net >= 0 ? [] : nettedOwners(trip, trip.meId).map((id) => nameOf(trip, id));
  return (
    <section className="panel px-4 py-4" aria-labelledby="trip-why">
      <h2 id="trip-why" className="text-lg font-bold text-ink">
        {formatAmount(Math.abs(net))} มาจากไหน
      </h2>
      <div className="mt-2 space-y-1">
        {rows.map((row) => (
          <Leader key={row.billId} label={`${row.title} (${row.own ? 'คุณจ่ายแทนคนอื่น' : 'ส่วนของคุณ'})`} amount={row.amount < 0 ? `−${formatAmount(-row.amount)}` : row.amount} />
        ))}
      </div>
      <hr className="perforation my-3" />
      <Leader label={net > 0 ? 'ได้คืน' : net < 0 ? 'ต้องโอน' : netText(0)} amount={Math.abs(net)} strong />
      {netted.length > 0 ? (
        <p className="mt-3 text-sm text-ink-soft wrap-anywhere">
          {netted.join(', ')} จ่ายบิลที่มีส่วนของคุณ แต่ระบบหักลบยอดของทุกบิลให้แล้ว คุณจึงไม่ต้องโอนให้ {netted.join(', ')} อีก
        </p>
      ) : null}
    </section>
  );
}

function Transfers({ trip, onChanged, onShowSlip }: { trip: TripView; onChanged: () => Promise<void>; onShowSlip: (transfer: TripTransferView) => void }) {
  const { toast, confirm } = useFeedback();
  const [busy, setBusy] = useState('');

  const mark = async (t: TripTransferView, received: boolean) => {
    const from = nameOf(trip, t.from);
    const yes = await confirm(
      received
        ? { title: `ได้รับเงินจาก ${from} แล้ว?`, body: `บันทึกว่าได้รับ ${formatAmount(t.amount)} บาทแล้วโดยไม่ผ่านการตรวจสลิป เช่น เงินสด`, confirmText: 'ได้รับแล้ว' }
        : { title: `เปลี่ยนเป็นยังไม่ได้รับจาก ${from}?`, body: `${from} จะได้แจ้งเตือน และต้องโอน ${formatAmount(t.amount)} บาทอีกครั้ง`, confirmText: 'ยังไม่ได้รับ', danger: true },
    );
    if (!yes) return;
    setBusy(t._id);
    try {
      await api(`/api/trips/${trip._id}/transfers/${t._id}`, { method: 'PATCH', json: { received } });
      toast.ok('บันทึกแล้ว');
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      await onChanged();
      setBusy('');
    }
  };

  return (
    <section className="panel px-4 pb-2 pt-4" aria-labelledby="trip-transfers">
      <h2 id="trip-transfers" className="text-lg font-bold text-ink">
        การโอนทั้งหมด
      </h2>
      {trip.transfers.length === 0 ? <p className="py-3 text-ink-soft">หักลบแล้วไม่มีใครต้องโอน</p> : null}
      <ul className="divide-y divide-line-soft">
        {trip.transfers.map((t) => {
          const paid = t.status === 'paid';
          const mine = t.to === trip.meId;
          return (
            <li key={t._id} className="py-3">
              <TransferLine from={nameOf(trip, t.from)} to={nameOf(trip, t.to)}>
                <span className="amount shrink-0 font-semibold text-ink">{formatAmount(t.amount)}</span>
              </TransferLine>
              <p className={`text-sm font-semibold ${paid ? 'text-paid' : 'text-owe'}`}>
                {paid ? `โอนแล้ว ${t.byAdmin ? '(ผู้ดูแลระบบยืนยัน)' : t.byHand ? '(ผู้รับยืนยัน)' : '(สลิปผ่านการตรวจ)'}` : 'ยังไม่โอน'}
              </p>
              {t.slip || (mine && trip.status === 'summed') ? (
                <div className="mt-2 flex flex-wrap items-start gap-2">
                  {t.slip ? (
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => onShowSlip(t)}>
                      ดูสลิป{t.slip.verified ? '' : ' (ไม่ผ่านการตรวจ)'}
                    </button>
                  ) : null}
                  {mine && trip.status === 'summed' ? (
                    <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== ''} onClick={() => void mark(t, !paid)}>
                      {paid ? 'เปลี่ยนเป็นยังไม่ได้รับ' : 'ได้รับเงินแล้ว'}
                    </button>
                  ) : null}
                  {mine && !paid && trip.status === 'summed' ? <RemindButton path={`/api/trips/${trip._id}/transfers/${t._id}/remind`} owing={t.status} /> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What the reader has to do now: the one card laid over the header. */
function MyCard({ trip }: { trip: TripView }) {
  const net = trip.money.find((m) => m.userId === trip.meId)?.net ?? 0;
  if (trip.status === 'open') {
    return (
      <Receipt>
        <div className="px-5 pb-4 pt-5">
          <h2 className="text-ink-soft">ถ้าจบทริปตอนนี้ {net === 0 ? 'คุณไม่มียอดค้าง' : net > 0 ? 'คุณจะได้คืน' : 'คุณต้องโอน'}</h2>
          <p className={`amount text-[2.5rem] font-bold leading-tight ${tone(net)}`}>{formatAmount(Math.abs(net))}</p>
          <hr className="perforation my-3" />
          <MoneyTable trip={trip} />
          <p className="mt-3 text-sm text-ink-soft">ยังไม่ต้องโอน ยอดจะเปลี่ยนเมื่อมีบิลเพิ่ม</p>
        </div>
      </Receipt>
    );
  }
  const toSend = trip.transfers.filter((t) => t.from === trip.meId && t.status === 'unpaid');
  const toGet = trip.transfers.filter((t) => t.to === trip.meId && t.status === 'unpaid');
  return (
    <Receipt>
      <div className="px-5 pb-4 pt-5">
        {toSend.length > 0 ? (
          <ul className="space-y-5">
            {toSend.map((t) => (
              <li key={t._id}>
                <h2 className="text-ink-soft wrap-anywhere">
                  โอนให้ {nameOf(trip, t.to)}
                  {toSend.length === 1 ? ' ครั้งเดียว จบทั้งทริป' : ''}
                </h2>
                <p className="amount text-[2.5rem] font-bold leading-tight text-ink">{formatAmount(t.amount)}</p>
                <Link href={`/trips/${trip._id}/pay/${t._id}`} className="btn btn-primary btn-block mt-3">
                  ดู QR และแนบสลิป
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <h2 className="text-ink-soft">{toGet.length > 0 ? `รอรับเงินจาก ${toGet.length} คน` : trip.status === 'closed' ? 'ทริปนี้จบแล้ว' : 'ส่วนของคุณ'}</h2>
            <p className="font-display text-[1.75rem] font-bold leading-tight text-paid">
              {toGet.length > 0 ? formatAmount(toGet.reduce((sum, t) => sum + Math.round(t.amount * 100), 0) / 100) : trip.status === 'closed' ? 'ทุกคนโอนครบแล้ว' : 'ไม่มีอะไรค้าง'}
            </p>
          </>
        )}
      </div>
    </Receipt>
  );
}

export default function TripPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = use(params);
  const { trip, error, reload } = useTrip(tripId);
  const { toast, confirm } = useFeedback();
  const [sheet, setSheet] = useState<'people' | 'bill' | null>(null);
  const [billId, setBillId] = useState('');
  const [slip, setSlip] = useState<TripTransferView | null>(null);

  if (!trip) {
    return (
      <main className="mx-auto max-w-lg px-4 py-16 text-center">
        {error ? (
          <div className="note note-error text-left">
            <p>{error}</p>
            <Link href="/history?tab=trips" className="btn btn-quiet btn-sm mt-3">
              ไปที่ทริปทั้งหมด
            </Link>
          </div>
        ) : (
          <Spinner label="กำลังโหลดทริป" />
        )}
      </main>
    );
  }

  const isMaker = trip.makerId === trip.meId;
  const done = trip.transfers.filter((t) => t.status === 'paid').length;
  const line =
    trip.status === 'open'
      ? `${trip.people.length > 5 ? `${trip.people.length} คน` : trip.people.map((p) => p.name).join(', ')} · ${trip.bills.length} บิล · ใช้ไปแล้ว ${formatAmount(totalOf(trip))}`
      : `สรุปแล้ว ${formatThaiDate(trip.summedAt ?? '')} · ${trip.status === 'closed' ? 'โอนครบแล้ว' : `โอนแล้ว ${done} จาก ${trip.transfers.length} รายการ`}`;

  const reopen = async () => {
    if (!(await confirm({ title: 'เปิดทริปกลับมาแก้?', body: 'ยอดที่สรุปไว้จะหายไป ทุกคนจะได้แจ้งเตือนว่ายังไม่ต้องโอน', confirmText: 'เปิดกลับมาแก้' }))) return;
    try {
      await api(`/api/trips/${trip._id}/summary`, { method: 'DELETE' });
      toast.ok('เปิดทริปแล้ว แก้บิลได้');
    } catch (e) {
      toast.error(errorText(e));
    }
    await reload();
  };

  return (
    <main>
      <TripHeader name={trip.name} line={line} />
      <div className="mx-auto -mt-8 grid max-w-5xl grid-cols-1 gap-4 px-4 lg:grid-cols-2 lg:items-start lg:gap-6">
        <div className="space-y-4">
          <MyCard trip={trip} />
          {trip.status === 'open' ? null : <WhereFrom trip={trip} />}
        </div>
        <div className="space-y-4 lg:pt-12">
          {trip.status === 'open' ? null : <Transfers trip={trip} onChanged={reload} onShowSlip={setSlip} />}
          <BillList trip={trip} onOpen={(bill) => setBillId(bill._id)} />
          {trip.status === 'open' ? (
            <>
              <button type="button" className="btn btn-primary btn-block" onClick={() => setSheet('bill')}>
                เพิ่มบิลที่ฉันจ่าย
              </button>
              <div className={`grid gap-2.5 ${isMaker ? 'grid-cols-2' : ''}`}>
                <button type="button" className="btn btn-quiet" onClick={() => setSheet('people')}>
                  {isMaker ? 'จัดการคน' : 'คนในทริป'}
                </button>
                {isMaker && trip.bills.length > 0 ? (
                  <Link href={`/trips/${trip._id}/end`} className="btn btn-quiet">
                    จบทริป สรุปยอด
                  </Link>
                ) : null}
              </div>
              {isMaker ? null : <p className="text-sm text-ink-soft">{nameOf(trip, trip.makerId)} เป็นคนสรุปยอดตอนจบทริป</p>}
            </>
          ) : trip.canReopen ? (
            <button type="button" className="btn btn-quiet" onClick={() => void reopen()}>
              ลืมบิล? เปิดทริปกลับมาแก้
            </button>
          ) : null}
        </div>
      </div>

      {trip.status === 'open' ? (
        <>
          <TripPeopleSheet trip={trip} open={sheet === 'people'} onClose={() => setSheet(null)} onChanged={reload} />
          <AddBillSheet tripId={trip._id} open={sheet === 'bill'} onClose={() => setSheet(null)} onChanged={reload} />
        </>
      ) : null}
      <TripBillSheet trip={trip} bill={trip.bills.find((b) => b._id === billId) ?? null} onClose={() => setBillId('')} onChanged={reload} />
      <Sheet open={slip !== null} onClose={() => setSlip(null)} title={slip ? `สลิปของ ${nameOf(trip, slip.from)}` : ''}>
        {slip?.slip ? (
          <>
            <p className="mb-2 text-sm text-ink-soft">ตรวจเมื่อ {formatThaiDateTime(slip.slip.checkedAt)}</p>
            <img src={slip.slip.imageUrl} alt="สลิป" className="mx-auto max-h-[65dvh] w-auto rounded-lg bg-table object-contain" />
          </>
        ) : null}
      </Sheet>
    </main>
  );
}
