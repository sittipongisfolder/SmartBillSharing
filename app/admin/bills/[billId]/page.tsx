'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useState } from 'react';
import { Spinner } from '@/components/ui/Bits';
import { BillStamp, ChargeLines, Leader, PaidSoFar, Receipt, ShareStamp } from '@/components/ui/Receipt';
import { useFeedback } from '@/components/ui/Feedback';
import ActivityList, { type ActivityRow } from '@/components/admin/ActivityList';
import { receiptLines, type ShownChargeLine } from '@/lib/chargeView';
import { TRIP_STATUS_TEXT, type AdminTrip } from '@/lib/client/trip';
import { api, errorText } from '@/lib/client/api';
import { isParticipantPaid } from '@/lib/billStatus';
import { formatThaiDateTime } from '@/lib/dates';
import { splitTypeLabel } from '@/lib/labels';
import { formatAmount } from '@/lib/money';
import { shareMoney } from '@/lib/shareMoney';

type Participant = {
  _id: string;
  kind?: string;
  userId?: string | null;
  name: string;
  amount: number;
  paidAmount?: number;
  paymentStatus?: string;
  slipInfo?: { imageUrl?: string; verified?: boolean } | null;
};

type Bill = {
  id: string;
  title: string;
  description?: string;
  total: number;
  splitType: string;
  billStatus?: string;
  stage?: string;
  createdAt?: string;
  items?: Array<{ items: string; price: number }>;
  chargeLines?: ShownChargeLine[];
  participants: Participant[];
  receiptImageUrl?: string;
  /** The trip it is settled with; its state decides what can still change. */
  trip?: AdminTrip | null;
  owner: { id: string; name: string | null; email: string | null } | null;
};

export default function AdminBillPage({ params }: { params: Promise<{ billId: string }> }) {
  const { billId } = use(params);
  const router = useRouter();
  const { toast, confirm } = useFeedback();
  const [bill, setBill] = useState<Bill | null>(null);
  const [activity, setActivity] = useState<ActivityRow[]>([]);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [b, a] = await Promise.all([
        api<{ bill: Bill }>(`/api/admin/bills/${billId}`),
        api<{ items: ActivityRow[] }>(`/api/admin/activity?targetType=bill&targetId=${billId}&limit=30`),
      ]);
      setBill(b.bill);
      setTitle(b.bill.title);
      setActivity(a.items);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [billId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await api(`/api/admin/bills/${billId}`, { method: 'PUT', json: body });
      toast.ok(done);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmTransfer = async (trip: AdminTrip, t: AdminTrip['transfers'][number]) => {
    const yes = await confirm({
      title: `ยืนยันแทน ${t.to} ว่าได้รับเงินแล้ว?`,
      body: `${t.from} โอน ${formatAmount(t.amount)} บาทให้ ${t.to} ทั้งสองคนจะได้แจ้งเตือน และคุณเปลี่ยนกลับเองไม่ได้ ใช้เมื่อผู้รับติดต่อไม่ได้และเห็นหลักฐานการโอนแล้ว`,
      confirmText: 'ยืนยันแทนผู้รับ',
      danger: true,
    });
    if (!yes) return;
    setBusy(true);
    try {
      await api(`/api/admin/trips/${trip._id}/transfers/${t._id}`, { method: 'PATCH' });
      toast.ok('ยืนยันการโอนแล้ว');
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      await load();
      setBusy(false);
    }
  };

  if (error) return <p className="note note-error">{error}</p>;
  if (!bill) {
    return (
      <div className="py-12 text-center">
        <Spinner />
      </div>
    );
  }

  const ownerId = bill.owner?.id ?? '';

  return (
    <div className="space-y-5">
      <Link href="/admin/bills" className="text-sm font-semibold text-ink-soft underline underline-offset-4 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
        บิลทั้งหมด
      </Link>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
        <Receipt>
          <div className="px-5 pb-3 pt-5">
            <p className="text-sm text-ink-soft">
              {splitTypeLabel(bill.splitType)} · {formatThaiDateTime(bill.createdAt)}
            </p>
            <h1 className="text-xl font-bold text-ink break-words">{bill.title}</h1>
            <p className="text-sm text-ink-soft">
              เจ้าของ{' '}
              {bill.owner ? (
                <Link href={`/admin/users/${bill.owner.id}`} className="underline max-sm:py-3.5">
                  {bill.owner.name}
                </Link>
              ) : (
                'ไม่พบบัญชี'
              )}
            </p>
            {bill.trip ? (
              <p className="text-sm text-ink-soft break-words">
                ทริป {bill.trip.name} · {TRIP_STATUS_TEXT[bill.trip.status]}
              </p>
            ) : null}
            <div className="mt-3 space-y-1">
              {(bill.items ?? []).map((it, i) => (
                <Leader key={i} label={it.items} amount={it.price} />
              ))}
              <ChargeLines lines={receiptLines({ ...bill, totalPrice: bill.total })?.lines} />
            </div>
            <hr className="perforation my-3" />
            <Leader label="รวม" amount={bill.total} strong />
            <div className="mt-3 flex justify-end">
              <BillStamp status={bill.billStatus} stage={bill.stage} />
            </div>
            {bill.receiptImageUrl ? (
              <a href={bill.receiptImageUrl} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm -ml-3 mt-2">
                ดูรูปใบเสร็จ
              </a>
            ) : null}
          </div>
        </Receipt>

        <div className="space-y-5">
          <section className="panel px-4 py-2" aria-label="ผู้ร่วมบิล">
            <ul className="divide-y divide-line-soft">
              {bill.participants.map((p) => {
                const isOwnerRow = !!p.userId && p.userId === ownerId;
                const paid = isParticipantPaid(p.paymentStatus);
                return (
                  <li key={p._id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-ink max-sm:leading-11">
                        {p.userId ? (
                          <Link href={`/admin/users/${p.userId}`} className="hover:underline max-sm:py-3">
                            {p.name}
                          </Link>
                        ) : (
                          p.name
                        )}
                        {isOwnerRow ? <span className="text-ink-soft"> · เจ้าของ</span> : p.kind === 'guest' ? <span className="text-ink-soft"> · Guest</span> : null}
                      </p>
                      <p className="amount text-sm text-ink-soft">{formatAmount(p.amount)}</p>
                      <PaidSoFar money={shareMoney(p, isOwnerRow)} />
                    </div>
                    {p.slipInfo?.imageUrl ? (
                      <a href={p.slipInfo.imageUrl} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                        สลิป{p.slipInfo.verified ? '' : ' (ไม่ผ่าน)'}
                      </a>
                    ) : null}
                    {!isOwnerRow && !bill.trip ? (
                      <>
                        <ShareStamp paid={paid} />
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={busy || bill.stage === 'draft'}
                          onClick={async () => {
                            const toPaid = !paid;
                            if (
                              await confirm({
                                title: toPaid ? `บันทึกว่า ${p.name} จ่ายแล้ว?` : `เปลี่ยน ${p.name} เป็นยังไม่จ่าย?`,
                                body: 'การแก้นี้บันทึกไว้ในประวัติของบิลในชื่อของคุณ',
                                confirmText: 'ยืนยัน',
                                danger: !toPaid,
                              })
                            )
                              await save(
                                { participants: [{ _id: p._id, paymentStatus: toPaid ? 'paid' : 'unpaid' }] },
                                'บันทึกแล้ว',
                              );
                          }}
                        >
                          {paid ? 'เป็นยังไม่จ่าย' : 'จ่ายแล้ว'}
                        </button>
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          {bill.trip && bill.trip.transfers.length > 0 ? (
            <section className="panel px-4 py-3" aria-labelledby="trip-title">
              <h2 id="trip-title" className="font-bold text-ink break-words">
                การโอนของทริป {bill.trip.name}
              </h2>
              <ul className="divide-y divide-line-soft">
                {bill.trip.transfers.map((t) => (
                  <li key={t._id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-medium text-ink">
                        {t.from} โอนให้ {t.to}
                      </p>
                      <p className="amount text-sm text-ink-soft">{formatAmount(t.amount)}</p>
                      {t.paid ? (
                        <p className="text-sm text-ink-soft">{t.byAdmin ? 'ผู้ดูแลระบบยืนยัน' : t.byHand ? 'ผู้รับยืนยัน' : 'สลิปผ่านการตรวจ'}</p>
                      ) : null}
                    </div>
                    {t.slip ? (
                      <a href={t.slip.imageUrl} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                        สลิป{t.slip.verified ? '' : ' (ไม่ผ่าน)'}
                      </a>
                    ) : null}
                    <ShareStamp paid={t.paid} />
                    {!t.paid && bill.trip ? (
                      <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void confirmTransfer(bill.trip!, t)}>
                        ยืนยันแทนผู้รับ
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="panel p-4" aria-labelledby="manage-title">
            <h2 id="manage-title" className="font-bold text-ink">
              จัดการบิล
            </h2>
            <label className="label mt-3" htmlFor="admin-bill-title">
              ชื่อบิล
            </label>
            <div className="flex gap-2">
              <input
                id="admin-bill-title"
                className="field flex-1"
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-quiet"
                disabled={busy || !title.trim() || title.trim() === bill.title}
                onClick={() => void save({ title: title.trim() }, 'เปลี่ยนชื่อบิลแล้ว')}
              >
                บันทึก
              </button>
            </div>
            <button
              type="button"
              className="btn btn-danger mt-4"
              disabled={busy}
              onClick={async () => {
                const yes = await confirm({
                  title: `ลบบิล "${bill.title}"?`,
                  body: 'ลบบิล บันทึกการจ่ายและสลิปของบิลนี้ทั้งหมด เรียกคืนไม่ได้ ประวัติการลบจะถูกบันทึกไว้',
                  confirmText: 'ลบบิล',
                  danger: true,
                });
                if (!yes) return;
                setBusy(true);
                try {
                  await api(`/api/admin/bills/${billId}`, { method: 'DELETE' });
                  toast.ok('ลบบิลแล้ว');
                  router.push('/admin/bills');
                } catch (e) {
                  toast.error(errorText(e));
                  setBusy(false);
                }
              }}
            >
              ลบบิลนี้
            </button>
          </section>

          <section className="panel px-4 py-3" aria-labelledby="bill-activity-title">
            <h2 id="bill-activity-title" className="font-bold text-ink">
              ประวัติของบิลนี้
            </h2>
            <ActivityList rows={activity} />
          </section>
        </div>
      </div>
    </div>
  );
}
