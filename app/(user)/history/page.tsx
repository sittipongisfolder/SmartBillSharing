'use client';
/* eslint-disable @next/next/no-img-element */

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useSearchParams } from 'next/navigation';
import {
  ArrowUturnLeftIcon,
  ChevronDownIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PhotoIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { Avatar, EmptyState, PageHeader, Spinner } from '@/components/ui/Bits';
import { BillStamp, Leader, MoneyLines, PaidSoFar, Receipt, ShareStamp, Stamp } from '@/components/ui/Receipt';
import { Sheet } from '@/components/ui/Sheet';
import { useFeedback } from '@/components/ui/Feedback';
import { rowsBeforeTotal, type ShownChargeLine } from '@/lib/chargeView';
import { api, errorText } from '@/lib/client/api';
import type { TripView } from '@/lib/client/trip';
import { formatThaiDate, formatThaiDateTime } from '@/lib/dates';
import { splitTypeLabel } from '@/lib/labels';
import { formatAmount } from '@/lib/money';
import { isParticipantPaid, isZeroShare } from '@/lib/billStatus';
import { shareMoney } from '@/lib/shareMoney';
import RemindButton from '@/components/RemindButton';
import TripList from '@/components/trip/TripList';
import EditBillSheet, { type EditableBill } from './EditBillSheet';

type IdRef = string | { _id: string; name?: string; email?: string } | undefined | null;

interface SlipInfo {
  imageUrl?: string;
  reference?: string;
  checkedAt?: string;
  verified?: boolean;
}

interface Participant {
  _id: string;
  userId?: IdRef;
  guestId?: IdRef;
  kind?: 'user' | 'guest_placeholder' | 'guest';
  name: string;
  amount: number;
  paidAmount?: number;
  paymentStatus?: string;
  slipInfo?: SlipInfo | null;
  paidAt?: string | null;
}

interface Bill {
  _id: string;
  title: string;
  totalPrice: number;
  splitType: string;
  createdBy: IdRef;
  createdAt: string;
  participants: Participant[];
  items?: Array<{ items: string; price: number }>;
  chargeLines?: ShownChargeLine[];
  description?: string;
  billStatus?: string;
  receiptImageUrl?: string;
  tripId?: string | null;
}

type Person = { _id: string; name: string; email: string };
type View = 'all' | 'owner' | 'participant';
type StatusFilter = 'all' | 'open' | 'paid';
type Picture = { title: string; caption?: string; url: string };

/** Bills shown at first, and added by each "show more". */
const PAGE = 10;
/** How often the list is looked at again while the page is in view. */
const REFRESH_MS = 30_000;

const idOf = (v: unknown): string =>
  !v ? '' : typeof v === 'string' ? v : typeof v === 'object' && '_id' in (v as object) ? String((v as { _id: unknown })._id) : '';

const isPaid = (p: Participant) => isParticipantPaid(p.paymentStatus);
const ownerNameOf = (b: Bill) => (b.createdBy && typeof b.createdBy === 'object' ? (b.createdBy.name ?? '') : '');
const isGuestRow = (p: Participant) => p.kind === 'guest' || p.kind === 'guest_placeholder' || (!!idOf(p.guestId) && !idOf(p.userId));

function BillDetail({
  bill,
  myId,
  busyKey,
  onMark,
  onCopyGuestLink,
  onShowPicture,
  onEdit,
  onDelete,
}: {
  bill: Bill;
  myId: string;
  busyKey: string | null;
  onMark: (bill: Bill, p: Participant, paid: boolean) => void;
  onCopyGuestLink: (bill: Bill, p: Participant) => void;
  onShowPicture: (picture: Picture) => void;
  onEdit: (bill: Bill) => void;
  onDelete: (bill: Bill) => void;
}) {
  const ownerId = idOf(bill.createdBy);
  const isOwner = ownerId === myId;
  const me = bill.participants.find((p) => idOf(p.userId) === myId);
  // Settled with its trip: nothing on it is paid by itself.
  const onTrip = Boolean(bill.tripId);
  const myMoney = !isOwner && me && !onTrip ? shareMoney(me) : null;
  const items = bill.items ?? [];
  // Who owes what now, Guests aside: they have no account to send a reminder to.
  const owing = isOwner && !onTrip
    ? bill.participants
        .filter((p) => idOf(p.userId) && idOf(p.userId) !== ownerId && shareMoney(p).due > 0)
        .map((p) => `${idOf(p.userId)}:${shareMoney(p).due}`)
        .join()
    : '';

  return (
    <div className="grid grid-cols-1 gap-5 px-1 pb-4 pt-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Receipt>
        <div className="px-5 pb-3 pt-5">
          <p className="text-sm text-ink-soft">
            {splitTypeLabel(bill.splitType)} · {formatThaiDateTime(bill.createdAt)}
          </p>
          {items.length > 0 ? (
            <div className="mt-3 space-y-1">
              {items.map((it, i) => (
                <Leader key={i} label={it.items} amount={it.price} />
              ))}
              <MoneyLines rows={rowsBeforeTotal(bill)} />
            </div>
          ) : null}
          <hr className="perforation my-3" />
          <Leader label="รวม" amount={bill.totalPrice} strong />
          {bill.description ? <p className="mt-3 whitespace-pre-line text-sm text-ink-soft wrap-anywhere">{bill.description}</p> : null}
          {bill.receiptImageUrl ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm mt-3 -ml-3"
              onClick={() => onShowPicture({ title: 'รูปใบเสร็จ', caption: bill.title, url: bill.receiptImageUrl! })}
            >
              <PhotoIcon className="h-5 w-5" aria-hidden="true" />
              ดูรูปใบเสร็จ
            </button>
          ) : null}
        </div>
      </Receipt>

      <div className="space-y-4">
        {onTrip ? (
          <div className="note note-warn">
            <p>บิลนี้อยู่ในทริป หักลบกับบิลอื่นแล้วโอนครั้งเดียวตอนจบ</p>
            <Link href={`/trips/${bill.tripId}`} className="btn btn-quiet btn-sm mt-2">
              ไปที่ทริป
            </Link>
          </div>
        ) : null}
        {myMoney && myMoney.due > 0 ? (
          <div className="panel flex items-center justify-between gap-3 p-4">
            <div>
              <p className="text-sm text-ink-soft">{myMoney.partlyPaid ? 'ส่วนของคุณที่ยังค้าง' : 'ส่วนของคุณ'}</p>
              <p className="amount text-2xl font-bold text-owe">{formatAmount(myMoney.due)}</p>
            </div>
            <Link href={`/bills/${bill._id}/pay`} className="btn btn-primary">
              จ่ายส่วนของฉัน
            </Link>
          </div>
        ) : null}

        <section className="panel px-4 py-2" aria-label="ผู้ร่วมบิล">
          <ul className="divide-y divide-line-soft">
            {bill.participants.map((p) => {
              const rowIsOwner = idOf(p.userId) === ownerId;
              const paid = isPaid(p);
              const guest = isGuestRow(p) && !rowIsOwner;
              const key = `${bill._id}:${p._id}`;
              const slip = p.slipInfo?.imageUrl ? p.slipInfo : null;
              const money = shareMoney(p, rowIsOwner);
              // What has to be handed back is between the owner and the person.
              const showsPaid = money.partlyPaid || isOwner || idOf(p.userId) === myId;
              return (
                <li key={p._id || p.name} className="py-3">
                  <div className="flex items-center gap-3">
                    <Avatar name={p.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-ink">
                        {p.name}
                        {rowIsOwner ? <span className="text-ink-soft"> · เจ้าของบิล</span> : guest ? <span className="text-ink-soft"> · Guest</span> : null}
                      </p>
                      <p className="amount text-sm text-ink-soft">{formatAmount(p.amount)}</p>
                      {showsPaid ? <PaidSoFar money={money} /> : null}
                    </div>
                    {rowIsOwner || (onTrip && !paid) ? null : <ShareStamp paid={paid} amount={p.amount} />}
                  </div>

                  {isOwner && !rowIsOwner ? (
                    <div className="ml-11 mt-2 flex flex-wrap gap-2">
                      {slip ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          onClick={() =>
                            onShowPicture({
                              title: `สลิปของ ${p.name}`,
                              caption: slip.checkedAt ? `ตรวจเมื่อ ${formatThaiDateTime(slip.checkedAt)}` : undefined,
                              url: slip.imageUrl!,
                            })
                          }
                        >
                          <PhotoIcon className="h-5 w-5" aria-hidden="true" />
                          ดูสลิป
                        </button>
                      ) : null}
                      {guest && !paid ? (
                        <button type="button" className="btn btn-quiet btn-sm" onClick={() => onCopyGuestLink(bill, p)}>
                          <LinkIcon className="h-5 w-5" aria-hidden="true" />
                          คัดลอกลิงก์ของ {p.name}
                        </button>
                      ) : null}
                      {p.amount > 0 && !onTrip ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={busyKey === key}
                          onClick={() => onMark(bill, p, !paid)}
                        >
                          {paid ? <ArrowUturnLeftIcon className="h-5 w-5" aria-hidden="true" /> : null}
                          {paid ? 'เปลี่ยนเป็นยังไม่จ่าย' : 'ได้รับเงินแล้ว (เงินสด/อื่น ๆ)'}
                        </button>
                      ) : null}
                      {guest && money.due > 0 ? <p className="w-full text-sm text-ink-soft">Guest ไม่มีบัญชีให้แจ้งเตือน คัดลอกลิงก์ส่งให้เองเพื่อทวง</p> : null}
                    </div>
                  ) : null}

                  {!isOwner && idOf(p.userId) === myId && slip ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm ml-8 mt-1"
                      onClick={() => onShowPicture({ title: 'สลิปของฉัน', url: slip.imageUrl! })}
                    >
                      <PhotoIcon className="h-5 w-5" aria-hidden="true" />
                      ดูสลิปของฉัน
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>

        {owing ? <RemindButton path={`/api/bills/${bill._id}/remind`} owing={owing} /> : null}

        {isOwner ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-quiet" onClick={() => onEdit(bill)}>
              <PencilSquareIcon className="h-5 w-5" aria-hidden="true" />
              แก้ไขบิล
            </button>
            <button type="button" className="btn btn-danger" onClick={() => onDelete(bill)}>
              <TrashIcon className="h-5 w-5" aria-hidden="true" />
              ลบบิล
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function HistoryPageContent() {
  const { data: session } = useSession();
  const myId = (session?.user as { id?: string } | undefined)?.id ?? '';
  const searchParams = useSearchParams();
  const targetBillId = searchParams.get('billId')?.trim() ?? '';
  const initialView = searchParams.get('view');
  const { toast, confirm } = useFeedback();

  const [tab, setTab] = useState<'bills' | 'trips'>(searchParams.get('tab') === 'trips' ? 'trips' : 'bills');
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View>(initialView === 'owner' || initialView === 'participant' ? initialView : 'all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [openId, setOpenId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, Bill>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [picture, setPicture] = useState<Picture | null>(null);
  const [editing, setEditing] = useState<Bill | null>(null);
  // On a trip's bill the people of the trip are the ones to choose from.
  const [tripPeople, setTripPeople] = useState<Person[] | null>(null);
  const [contacts, setContacts] = useState<Person[]>([]);
  const scrolledTo = useRef<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    try {
      const data = await api<{ bills: Bill[] }>('/api/bills');
      setBills(data.bills ?? []);
      setFailed(false);
    } catch {
      // A failed refresh in the background keeps the list on screen.
      if (!quiet) setFailed(true);
    }
  }, []);

  const loadDetail = useCallback(async (billId: string) => {
    try {
      const data = await api<{ bill: Bill }>(`/api/bills/${billId}`);
      setDetails((prev) => ({ ...prev, [billId]: data.bill }));
    } catch (e) {
      toast.error(errorText(e));
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Fresh when the person comes back to the tab, and now and then while they look.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void load(true);
      if (openId) void loadDetail(openId);
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [load, loadDetail, openId]);

  useEffect(() => {
    api<{ users?: Person[] }>('/api/users?scope=contacts')
      .then((d) => setContacts(d.users ?? []))
      .catch(() => setContacts([]));
  }, []);

  const filtered = useMemo(() => {
    const keyword = q.trim().toLowerCase();
    return (bills ?? [])
      .filter((b) => {
        const isOwner = idOf(b.createdBy) === myId;
        if (view === 'owner' && !isOwner) return false;
        if (view === 'participant' && isOwner) return false;

        if (status !== 'all') {
          const settled = isOwner
            ? b.billStatus === 'paid'
            : (() => {
                const me = b.participants.find((p) => idOf(p.userId) === myId);
                return !me || isPaid(me) || isZeroShare(me.amount);
              })();
          if (status === 'paid' ? !settled : settled) return false;
        }

        if (!keyword) return true;
        const haystack = [b.title, ownerNameOf(b), ...b.participants.map((p) => p.name)].join(' ').toLowerCase();
        return haystack.includes(keyword);
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [bills, myId, q, status, view]);

  useEffect(() => setShown(PAGE), [view, status, q]);

  const toggle = (billId: string) => {
    const opening = openId !== billId;
    setOpenId(opening ? billId : null);
    if (opening) void loadDetail(billId);
  };

  // A link to one bill (from a notification or the home page) opens it.
  useEffect(() => {
    if (!targetBillId || !bills || scrolledTo.current === targetBillId) return;
    const index = filtered.findIndex((b) => b._id === targetBillId);
    if (index === -1) return;
    scrolledTo.current = targetBillId;
    if (index >= shown) setShown(index + 1);
    setOpenId(targetBillId);
    void loadDetail(targetBillId);
    requestAnimationFrame(() =>
      document.getElementById(`bill-${targetBillId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );
  }, [bills, filtered, loadDetail, shown, targetBillId]);

  const markPaid = async (bill: Bill, p: Participant, paid: boolean) => {
    if (paid) {
      const yes = await confirm({
        title: `บันทึกว่า ${p.name} จ่ายแล้ว?`,
        body: `ใช้เมื่อได้รับ ${formatAmount(shareMoney(p).due)} บาทแล้วโดยไม่ผ่านการตรวจสลิป เช่น เงินสด`,
        confirmText: 'บันทึกว่าจ่ายแล้ว',
      });
      if (!yes) return;
    }
    const key = `${bill._id}:${p._id}`;
    setBusyKey(key);
    try {
      await api(`/api/bills/${bill._id}/participants`, {
        method: 'PATCH',
        json: { participantId: p._id, paymentStatus: paid ? 'paid' : 'unpaid' },
      });
      toast.ok(paid ? `บันทึกแล้ว ${p.name} จ่ายแล้ว` : `เปลี่ยน ${p.name} เป็นยังไม่จ่ายแล้ว`);
      await Promise.all([load(true), loadDetail(bill._id)]);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusyKey(null);
    }
  };

  const edit = async (bill: Bill) => {
    try {
      const trip = bill.tripId ? (await api<{ trip: TripView }>(`/api/trips/${bill.tripId}`)).trip : null;
      setTripPeople(trip && trip.people.map((p) => ({ _id: p.userId, name: p.name, email: '' })));
      setEditing(bill);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const copyGuestLink = async (bill: Bill, p: Participant) => {
    try {
      const data = await api<{ invitePath: string }>(
        `/api/bills/${encodeURIComponent(bill._id)}/invite?participantId=${encodeURIComponent(p._id)}`,
      );
      await navigator.clipboard.writeText(`${window.location.origin}${data.invitePath}`);
      toast.ok(`คัดลอกลิงก์ของ ${p.name} แล้ว ส่งให้ทาง LINE ได้เลย`);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const deleteBill = async (bill: Bill) => {
    const paidSomeone = bill.participants.some((p) => idOf(p.userId) !== idOf(bill.createdBy) && shareMoney(p).paidAmount > 0);
    const yes = await confirm({
      title: `ลบบิล "${bill.title}"?`,
      body: paidSomeone
        ? 'มีคนจ่ายบิลนี้แล้ว การลบจะลบบันทึกการจ่ายและสลิปทั้งหมด และเรียกคืนไม่ได้'
        : 'บิลที่ลบแล้วเรียกคืนไม่ได้',
      confirmText: 'ลบบิล',
      danger: true,
    });
    if (!yes) return;
    try {
      await api(`/api/bills/${bill._id}`, { method: 'DELETE' });
      setBills((prev) => (prev ?? []).filter((b) => b._id !== bill._id));
      setOpenId(null);
      toast.ok('ลบบิลแล้ว');
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const views: Array<[View, string]> = [
    ['all', 'ทั้งหมด'],
    ['owner', 'ที่ฉันสร้าง'],
    ['participant', 'ที่ฉันร่วมจ่าย'],
  ];

  return (
    <main className="mx-auto max-w-5xl px-4 pt-6">
      <PageHeader title="บิล" />

      <div className="mb-4 grid max-w-sm grid-cols-2 gap-1 rounded-xl bg-paper p-1 ring-1 ring-line" role="tablist" aria-label="บิลหรือทริป">
        {(
          [
            ['bills', 'บิลทั้งหมด'],
            ['trips', 'ทริป'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => {
              setTab(key);
              // A reload, and Back from a trip, open the same tab.
              window.history.replaceState(null, '', key === 'trips' ? '/history?tab=trips' : '/history');
            }}
            className={`min-h-11 rounded-lg font-display text-[0.9375rem] font-semibold ${tab === key ? 'bg-ink text-white' : 'text-ink-soft hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'trips' ? <TripList /> : (
      <>
      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
        <div className="flex gap-1 overflow-x-auto rounded-xl bg-paper p-1 ring-1 ring-line" role="tablist" aria-label="บิลของใคร">
          {views.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={view === key}
              onClick={() => setView(key)}
              className={`min-h-11 whitespace-nowrap rounded-lg px-3 sm:min-h-10 font-display text-[0.9375rem] font-semibold ${
                view === key ? 'bg-ink text-white' : 'text-ink-soft hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-1 gap-2">
          <div className="relative flex-1">
            <label htmlFor="bill-search" className="sr-only">
              ค้นหาบิล
            </label>
            <MagnifyingGlassIcon
              className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint"
              aria-hidden="true"
            />
            <input
              id="bill-search"
              type="search"
              className="field pl-10"
              placeholder="ชื่อบิลหรือชื่อคน"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <label htmlFor="bill-status" className="sr-only">
            สถานะ
          </label>
          <select
            id="bill-status"
            className="field w-auto"
            value={status}
            onChange={(e) => setStatus(e.target.value as StatusFilter)}
          >
            <option value="all">ทุกสถานะ</option>
            <option value="open">ยังค้างอยู่</option>
            <option value="paid">จ่ายครบแล้ว</option>
          </select>
        </div>
      </div>

      {failed ? (
        <div className="note note-error mb-4">
          โหลดบิลไม่สำเร็จ{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>
            ลองอีกครั้ง
          </button>
        </div>
      ) : null}

      {bills === null && !failed ? (
        <div className="py-12 text-center">
          <Spinner label="กำลังโหลดบิล" />
        </div>
      ) : bills && bills.length === 0 ? (
        <EmptyState
          title="ยังไม่มีบิล"
          action={
            <Link href="/open-bill" className="btn btn-primary">
              สร้างบิลแรก
            </Link>
          }
        >
          บิลที่คุณสร้าง และบิลที่เพื่อนใส่ชื่อคุณ จะอยู่ที่นี่
        </EmptyState>
      ) : bills && filtered.length === 0 ? (
        <p className="py-10 text-center text-ink-soft">ไม่มีบิลที่ตรงกับตัวกรอง</p>
      ) : (
        <>
          <ul className="space-y-2">
            {filtered.slice(0, shown).map((bill) => {
              const isOwner = idOf(bill.createdBy) === myId;
              const me = bill.participants.find((p) => idOf(p.userId) === myId);
              const myMoney = me ? shareMoney(me) : null;
              const open = openId === bill._id;
              const detail = details[bill._id];
              return (
                <li key={bill._id} id={`bill-${bill._id}`} className="panel scroll-mt-20 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggle(bill._id)}
                    aria-expanded={open}
                    aria-controls={`bill-detail-${bill._id}`}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-[1.0625rem] font-semibold text-ink">{bill.title}</p>
                      <p className="break-words text-sm text-ink-soft sm:truncate">
                        <span className="whitespace-nowrap">{formatThaiDate(bill.createdAt)}</span> ·{' '}
                        {isOwner ? 'คุณสร้าง' : `${ownerNameOf(bill) || 'เพื่อน'} สร้าง`} ·{' '}
                        <span className="whitespace-nowrap">{bill.participants.length} คน</span>
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className="amount font-bold text-ink">
                        {formatAmount(isOwner || !me ? bill.totalPrice : myMoney?.partlyPaid ? myMoney.due : me.amount)}
                      </span>
                      {bill.tripId && bill.billStatus !== 'paid' ? (
                        <Stamp kind="wait">อยู่ในทริป</Stamp>
                      ) : isOwner || !me ? (
                        <BillStamp status={bill.billStatus} />
                      ) : (
                        <ShareStamp paid={isPaid(me) || isZeroShare(me.amount)} />
                      )}
                    </div>
                    <ChevronDownIcon
                      className={`h-5 w-5 shrink-0 text-ink-faint transition-transform ${open ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                  {open ? (
                    <div id={`bill-detail-${bill._id}`} className="border-t border-line-soft bg-table/40 px-3 pt-4">
                      {detail ? (
                        <BillDetail
                          bill={detail}
                          myId={myId}
                          busyKey={busyKey}
                          onMark={(b, p, paid) => void markPaid(b, p, paid)}
                          onCopyGuestLink={(b, p) => void copyGuestLink(b, p)}
                          onShowPicture={setPicture}
                          onEdit={(b) => void edit(b)}
                          onDelete={(b) => void deleteBill(b)}
                        />
                      ) : (
                        <div className="py-6 text-center">
                          <Spinner />
                        </div>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {filtered.length > shown ? (
            <div className="mt-4 text-center">
              <button type="button" className="btn btn-quiet" onClick={() => setShown((n) => n + PAGE)}>
                แสดงเพิ่ม (เหลืออีก {filtered.length - shown} บิล)
              </button>
            </div>
          ) : null}
        </>
      )}

      </>
      )}

      <Sheet open={picture !== null} onClose={() => setPicture(null)} title={picture?.title ?? ''}>
        {picture ? (
          <div>
            {picture.caption ? <p className="mb-2 text-sm text-ink-soft">{picture.caption}</p> : null}
            <img src={picture.url} alt={picture.title} className="mx-auto max-h-[65dvh] w-auto rounded-lg bg-table object-contain" />
            <a href={picture.url} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm mt-3">
              เปิดรูปเต็มในแท็บใหม่
            </a>
          </div>
        ) : null}
      </Sheet>

      <EditBillSheet
        open={editing !== null}
        onClose={() => setEditing(null)}
        bill={editing as EditableBill | null}
        users={tripPeople ?? contacts}
        onSaved={(updated) => {
          setDetails((prev) => ({ ...prev, [updated._id]: updated as unknown as Bill }));
          void load(true);
          void loadDetail(updated._id);
        }}
      />
    </main>
  );
}

export default function HistoryPage() {
  return (
    <Suspense
      fallback={
        <div className="py-12 text-center">
          <Spinner label="กำลังโหลดบิล" />
        </div>
      }
    >
      <HistoryPageContent />
    </Suspense>
  );
}
