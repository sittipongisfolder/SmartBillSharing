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
import { draftState, expiryText, type DraftSummary } from '@/lib/client/draftSummary';
import type { TripRow } from '@/lib/client/trip';
import { formatAmount } from '@/lib/money';
import { formatThaiDate } from '@/lib/dates';

/** How many bills each list shows before "see all". */
const SHOWN = 5;

function sumSatang(values: number[]): number {
  return values.reduce((s, v) => s + Math.round(v * 100), 0) / 100;
}

function ToPayRow({ view }: { view: BillForViewer }) {
  const { bill, myDue } = view;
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
        <span className="amount text-lg font-bold text-owe">{formatAmount(myDue)}</span>
        <Link href={`/bills/${bill._id}/pay`} className="btn btn-primary btn-sm">
          จ่าย
        </Link>
      </div>
    </li>
  );
}

/** One open Transfer of a trip, beside the bills it stands for. */
function TripRowLine({ title, text, amount, href, pay = false }: { title: string; text: string; amount: number; href: string; pay?: boolean }) {
  return (
    <li className="flex items-center gap-3 py-3">
      <Link href={href} className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">{title}</span>
        <span className="block truncate text-sm text-ink-soft">{text}</span>
      </Link>
      <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
        <span className={`amount text-lg font-bold ${pay ? 'text-owe' : 'text-ink'}`}>{formatAmount(amount)}</span>
        {pay ? (
          <Link href={href} className="btn btn-primary btn-sm" aria-label={`โอนทริป ${title}`}>
            จ่าย
          </Link>
        ) : null}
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

function DraftRow({ draft }: { draft: DraftSummary }) {
  return (
    <li className="flex items-center gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-ink">{draft.title}</p>
        <p className={`text-sm ${draft.hasDeleted ? 'text-owe' : 'text-ink-soft'}`}>{draftState(draft)}</p>
        <p className="text-sm text-ink-soft">{expiryText(draft.expiresAt)}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
        <span className="amount text-lg font-bold text-ink">{formatAmount(draft.totalPrice)}</span>
        <Link href={`/open-bill/new?draft=${draft._id}`} className="btn btn-quiet btn-sm" aria-label={`ทำต่อ ${draft.title}`}>
          ทำต่อ
        </Link>
      </div>
    </li>
  );
}

export default function Dashboard() {
  const { data: session } = useSession();
  const viewerId = (session?.user as { id?: string } | undefined)?.id ?? '';
  const firstName = (session?.user?.name ?? '').split(/\s+/)[0];

  const [bills, setBills] = useState<ApiBill[] | null>(null);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    // Each list shows as soon as its own answer comes, whatever the other one does.
    const got = await Promise.allSettled([
      api<{ bills: ApiBill[] }>('/api/bills').then((data) => setBills(data.bills ?? [])),
      api<{ trips: TripRow[] }>('/api/trips').then((data) => setTrips(data.trips ?? [])),
      api<{ drafts: DraftSummary[] }>('/api/bills/draft').then((data) => setDrafts(data.drafts ?? [])),
    ]);
    setFailed(got.some((one) => one.status === 'rejected'));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const { toPay, waiting, tripsToPay, tripsWaiting, iOwe, owedToMe } = useMemo(() => {
    const views = (bills ?? []).map((b) => viewBill(b, viewerId));
    const toPay = views.filter((v) => v.myDue > 0);
    const waiting = views.filter((v) => v.isOwner && v.unpaid.length > 0);
    const open = trips.flatMap((trip) => trip.transfers.filter((t) => t.status === 'unpaid').map((t) => ({ trip, ...t })));
    const tripsToPay = open.filter((t) => t.sends);
    const tripsWaiting = open.filter((t) => !t.sends);
    return {
      tripsToPay,
      tripsWaiting,
      toPay,
      waiting,
      iOwe: sumSatang([...toPay.map((v) => v.myDue), ...tripsToPay.map((t) => t.amount)]),
      owedToMe: sumSatang([...waiting.map((v) => v.owedToOwner), ...tripsWaiting.map((t) => t.amount)]),
    };
  }, [bills, trips, viewerId]);

  // A draft with a shop came from a spin of "กินไหนดี": all it waits for is the receipt.
  const waitingForReceipt = drafts.filter((draft) => draft.shop);
  const otherDrafts = drafts.filter((draft) => !draft.shop);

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
              <div className="grid grid-cols-2 gap-2.5">
                <Link href="/open-bill" className="btn btn-primary">
                  <PlusIcon className="h-5 w-5" aria-hidden="true" />
                  สร้างบิลใหม่
                </Link>
                <Link href="/lunch" className="btn btn-quiet border-ink">
                  กินไหนดี
                </Link>
              </div>
            </div>
          </Receipt>
        </section>

        <div className="space-y-6">
          {failed ? (
            <div className="note note-error">
              โหลดบิลไม่สำเร็จ{' '}
              <button type="button" className="font-semibold underline" onClick={() => void load()}>
                ลองอีกครั้ง
              </button>
            </div>
          ) : null}

          {waitingForReceipt.length > 0 ? (
            <section className="panel px-4 py-3" aria-labelledby="receipt-title">
              <h2 id="receipt-title" className="text-lg font-bold text-ink">
                รอใบเสร็จ
              </h2>
              <p className="text-sm text-ink-soft">ร้านที่สุ่มได้ กินเสร็จแล้วถ่ายใบเสร็จได้เลย</p>
              <ul className="divide-y divide-line-soft">
                {waitingForReceipt.map((draft) => (
                  <li key={draft._id} className="flex items-center gap-3 py-3">
                    <Link href={`/open-bill/new?draft=${draft._id}`} className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{draft.title}</span>
                      <span className={`block text-sm ${draft.hasDeleted ? 'text-owe' : 'text-ink-soft'}`}>
                        {draftState(draft)} · {expiryText(draft.expiresAt)}
                      </span>
                    </Link>
                    <Link href={`/open-bill/new?draft=${draft._id}`} className="btn btn-primary btn-sm shrink-0" aria-label={`ถ่ายใบเสร็จของ ${draft.title}`}>
                      ถ่ายใบเสร็จ
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {otherDrafts.length > 0 ? (
            <section className="panel px-4 py-3" aria-labelledby="drafts-title">
              <h2 id="drafts-title" className="text-lg font-bold text-ink">
                บิลที่ทำค้างไว้
              </h2>
              <ul className="divide-y divide-line-soft">
                {otherDrafts.map((draft) => (
                  <DraftRow key={draft._id} draft={draft} />
                ))}
              </ul>
            </section>
          ) : null}

          <AccountChecklist />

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
            ) : toPay.length + tripsToPay.length === 0 ? (
              <p className="py-4 text-ink-soft">ไม่มีบิลค้างจ่าย</p>
            ) : (
              <ul className="divide-y divide-line-soft">
                {tripsToPay.map((t) => (
                  <TripRowLine key={t._id} title={t.trip.name} text={`ทั้งทริป โอนให้ ${t.otherName}`} amount={t.amount} href={`/trips/${t.trip._id}/pay/${t._id}`} pay />
                ))}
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
            ) : waiting.length + tripsWaiting.length === 0 ? (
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
                {tripsWaiting.map((t) => (
                  <TripRowLine key={t._id} title={t.trip.name} text={`ทั้งทริป รอ ${t.otherName} โอน`} amount={t.amount} href={`/trips/${t.trip._id}`} />
                ))}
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
