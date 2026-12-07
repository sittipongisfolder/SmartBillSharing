'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import { PlusIcon } from '@heroicons/react/24/outline';
import { Avatar, EmptyState, Spinner } from '@/components/ui/Bits';
import AccountChecklist from '@/components/AccountChecklist';
import { Leader, Receipt } from '@/components/ui/Receipt';
import { api } from '@/lib/client/api';
import { participantName, viewBill, type ApiBill, type BillForViewer, ownerName } from '@/lib/client/billView';
import { formatAmount } from '@/lib/money';
import { formatThaiDate } from '@/lib/dates';

/** How many bills each list shows before "see all". */
const SHOWN = 5;

function sumSatang(values: number[]): number {
  return values.reduce((s, v) => s + Math.round(v * 100), 0) / 100;
}

function ToPayRow({ view }: { view: BillForViewer }) {
  const { bill, mine } = view;
  return (
    <li className="flex items-center gap-3 py-3">
      <Avatar name={ownerName(bill)} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-ink">{bill.title}</p>
        <p className="truncate text-sm text-ink-soft">
          จ่ายให้ {ownerName(bill) || 'เจ้าของบิล'} · {formatThaiDate(bill.createdAt)}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
        <span className="amount text-lg font-bold text-owe">{formatAmount(mine?.amount ?? 0)}</span>
        <Link href={`/bills/${bill._id}/pay`} className="btn btn-primary btn-sm">
          จ่าย
        </Link>
      </div>
    </li>
  );
}

function WaitingRow({ view }: { view: BillForViewer }) {
  const { bill, unpaid, owedToOwner } = view;
  const names = unpaid.map(participantName).filter(Boolean);
  return (
    <li>
      <Link href={`/history?billId=${bill._id}`} className="flex items-center gap-3 rounded-lg py-3 hover:bg-table/60">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-ink">{bill.title}</p>
          <p className="truncate text-sm text-ink-soft">
            ยังไม่จ่าย {unpaid.length} คน: {names.slice(0, 3).join(', ')}
            {names.length > 3 ? ` และอีก ${names.length - 3} คน` : ''}
          </p>
        </div>
        <span className="amount shrink-0 text-lg font-bold text-ink">{formatAmount(owedToOwner)}</span>
      </Link>
    </li>
  );
}

export default function Dashboard() {
  const { data: session } = useSession();
  const viewerId = (session?.user as { id?: string } | undefined)?.id ?? '';
  const firstName = (session?.user?.name ?? '').split(/\s+/)[0];

  const [bills, setBills] = useState<ApiBill[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{ bills: ApiBill[] }>('/api/bills');
      setBills(data.bills ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const { toPay, waiting, iOwe, owedToMe } = useMemo(() => {
    const views = (bills ?? []).map((b) => viewBill(b, viewerId));
    const toPay = views.filter((v) => !v.isOwner && v.mine && v.mine.paymentStatus !== 'paid' && (v.mine.amount ?? 0) > 0);
    const waiting = views.filter((v) => v.isOwner && v.unpaid.length > 0);
    return {
      toPay,
      waiting,
      iOwe: sumSatang(toPay.map((v) => v.mine?.amount ?? 0)),
      owedToMe: sumSatang(waiting.map((v) => v.owedToOwner)),
    };
  }, [bills, viewerId]);

  return (
    <main className="mx-auto max-w-5xl px-4 pt-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:items-start">
        {/* The balance, printed as a receipt: the one thing to know on opening the app. */}
        <section aria-labelledby="balance-title">
          <Receipt>
            <div className="px-5 pb-3 pt-5">
              <h1 id="balance-title" className="text-xl font-bold text-ink">
                {firstName ? `สวัสดี ${firstName}` : 'ยอดของคุณ'}
              </h1>
              <p className="text-sm text-ink-soft">ยอดค้างทั้งหมดตอนนี้</p>

              {bills === null && !failed ? (
                <div className="py-6">
                  <Spinner />
                </div>
              ) : (
                <div className="mt-4 space-y-2">
                  <Leader label="คุณต้องจ่าย" amount={<span className={iOwe > 0 ? 'text-owe' : ''}>{formatAmount(iOwe)}</span>} />
                  <Leader
                    label="เพื่อนต้องจ่ายคุณ"
                    amount={<span className={owedToMe > 0 ? 'text-paid' : ''}>{formatAmount(owedToMe)}</span>}
                  />
                </div>
              )}

              <hr className="perforation my-4" />
              <Link href="/open-bill" className="btn btn-primary btn-block">
                <PlusIcon className="h-5 w-5" aria-hidden="true" />
                สร้างบิลใหม่
              </Link>
            </div>
          </Receipt>
        </section>

        <div className="space-y-6">
          <AccountChecklist />
          {failed ? (
            <div className="note note-error">
              โหลดบิลไม่สำเร็จ{' '}
              <button type="button" className="font-semibold underline" onClick={() => void load()}>
                ลองอีกครั้ง
              </button>
            </div>
          ) : null}

          <section className="panel px-4 py-3" aria-labelledby="to-pay-title">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="to-pay-title" className="text-lg font-bold text-ink">
                ต้องจ่าย
              </h2>
              {toPay.length > SHOWN ? (
                <Link href="/history?view=participant" className="text-sm font-semibold text-ink-soft underline underline-offset-4">
                  ดูทั้งหมด {toPay.length} บิล
                </Link>
              ) : null}
            </div>
            {bills === null ? (
              <div className="py-6 text-center">
                <Spinner />
              </div>
            ) : toPay.length === 0 ? (
              <p className="py-4 text-ink-soft">ไม่มีบิลค้างจ่าย</p>
            ) : (
              <ul className="divide-y divide-line-soft">
                {toPay.slice(0, SHOWN).map((v) => (
                  <ToPayRow key={v.bill._id} view={v} />
                ))}
              </ul>
            )}
          </section>

          <section className="panel px-4 py-3" aria-labelledby="waiting-title">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="waiting-title" className="text-lg font-bold text-ink">
                รอเพื่อนจ่าย
              </h2>
              {waiting.length > SHOWN ? (
                <Link href="/history?view=owner" className="text-sm font-semibold text-ink-soft underline underline-offset-4">
                  ดูทั้งหมด {waiting.length} บิล
                </Link>
              ) : null}
            </div>
            {bills === null ? (
              <div className="py-6 text-center">
                <Spinner />
              </div>
            ) : waiting.length === 0 ? (
              (bills?.length ?? 0) === 0 ? (
                <div className="py-3">
                  <EmptyState
                    title="ยังไม่มีบิล"
                    action={
                      <Link href="/open-bill" className="btn btn-primary">
                        สร้างบิลแรก
                      </Link>
                    }
                  >
                    ถ่ายรูปใบเสร็จหรือกรอกรายการเอง แล้วเลือกเพื่อนที่จะหารด้วย
                  </EmptyState>
                </div>
              ) : (
                <p className="py-4 text-ink-soft">ทุกคนจ่ายครบในบิลของคุณแล้ว</p>
              )
            ) : (
              <ul className="divide-y divide-line-soft">
                {waiting.slice(0, SHOWN).map((v) => (
                  <WaitingRow key={v.bill._id} view={v} />
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
