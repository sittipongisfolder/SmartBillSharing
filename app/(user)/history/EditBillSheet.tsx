'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import MoneyInput from '@/components/MoneyInput';
import { ChargeLines, Leader } from '@/components/ui/Receipt';
import { Sheet } from '@/components/ui/Sheet';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { askBeforeDiscard, EDIT_BILL_DISCARD_QUESTION } from '@/lib/client/discardChanges';
import { isDirty } from '@/lib/client/unsavedGuard';
import { useUnsavedGuard } from '@/lib/client/useUnsavedGuard';
import { paidAmountOf } from '@/lib/billStatus';
import { hasCharges, type ShownChargeLine } from '@/lib/chargeView';
import { fixedMoney, fixedMoneyNote } from '@/lib/fixedMoney';
import { editedEqualShares, formatAmount, normalizeMoneyText, toSatang } from '@/lib/money';
import { editedShareText, shareMoney } from '@/lib/shareMoney';

type IdRef = string | { _id: string } | undefined;

export type EditableBill = {
  _id: string;
  title: string;
  totalPrice: number;
  splitType: string;
  createdBy: string | { _id: string; name?: string };
  description?: string;
  items?: Array<{ items: string; price: number }>;
  chargeLines?: ShownChargeLine[];
  wholeBaht?: boolean;
  participants: Array<{
    _id: string;
    kind?: string;
    userId?: IdRef;
    guestId?: IdRef;
    name: string;
    amount: number;
    paidAmount?: number;
    paymentStatus?: string;
  }>;
};

type Person = { _id: string; name: string; email: string };

type ItemRow = { key: string; items: string; price: number | '' };
type PersonRow = { key: string; userId: string; name: string; amount: number | ''; /** Counted as received so far; 0 on the owner's own row. */ paidAmount: number };

const idOf = (v: unknown): string =>
  !v ? '' : typeof v === 'string' ? v : typeof v === 'object' && '_id' in (v as object) ? String((v as { _id: unknown })._id) : '';

let seq = 0;
const nextKey = () => `row-${++seq}`;

const normalizeMoney = normalizeMoneyText;

const moneyOf = (text: string): number | '' => (text === '' ? '' : Number(text));

const sum = (values: Array<number | ''>) => values.reduce<number>((s, v) => s + toSatang(Number(v) || 0), 0) / 100;

/** The money of a bill with Charge lines or rounding, to read: how the Bill total is made, and everyone's Share. */
function SettledMoney({ bill, ownerId }: { bill: EditableBill; ownerId: string }) {
  return (
    <>
      <section aria-labelledby="settled-total">
        <h3 id="settled-total" className="font-semibold text-ink">
          ยอดของบิล
        </h3>
        <div className="mt-2 space-y-1">
          <Leader label="รวมรายการ" amount={sum((bill.items ?? []).map((it) => it.price))} />
          <ChargeLines lines={bill.chargeLines} />
          <Leader label="ยอดรวมของบิล" amount={bill.totalPrice} strong />
        </div>
      </section>
      <section aria-labelledby="settled-shares">
        <h3 id="settled-shares" className="font-semibold text-ink">
          ยอดของแต่ละคน
        </h3>
        <div className="mt-2 space-y-1">
          {bill.participants.map((p) => (
            <Leader key={p._id} label={idOf(p.userId) === ownerId ? `${p.name} (คุณ)` : p.name} amount={p.amount} />
          ))}
        </div>
        {bill.wholeBaht ? <p className="hint">ปัดยอดเป็นบาทเต็ม เจ้าของบิลรับส่วนต่าง</p> : null}
      </section>
    </>
  );
}

/**
 * Editing a published bill, under the rules the server keeps:
 * a person with money counted keeps their place, and a new share leaves them
 * owing, or owed, the difference; a bill split by item, one with guests, or
 * one with Charge lines or whole-baht rounding changes only its title and note.
 */
export default function EditBillSheet({
  open,
  onClose,
  bill,
  users,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  bill: EditableBill | null;
  users: Person[];
  onSaved: (updated: EditableBill) => void;
}) {
  const { toast, confirm } = useFeedback();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [items, setItems] = useState<ItemRow[]>([]);
  const [total, setTotal] = useState<number | ''>('');
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [saving, setSaving] = useState(false);
  // A new object per refusal, so the same text a second time is still a new refusal.
  const [error, setError] = useState<{ text: string } | null>(null);
  const refuse = (text: string) => setError({ text });
  // The bill the fields were last loaded from; null until the load effect has run for this open.
  const [loadedFrom, setLoadedFrom] = useState<EditableBill | null>(null);

  const ownerId = bill ? idOf(bill.createdBy) : '';
  const isEqual = bill?.splitType === 'equal';
  const fixed = bill ? fixedMoney(bill) : null;

  useEffect(() => {
    if (!open || !bill) {
      setLoadedFrom(null);
      return;
    }
    setLoadedFrom(bill);
    setTitle(bill.title ?? '');
    setDescription(bill.description ?? '');
    setItems((bill.items ?? []).map((it) => ({ key: nextKey(), items: it.items, price: it.price })));
    setTotal(Number(bill.totalPrice) || '');
    setPeople(
      bill.participants
        .filter((p) => idOf(p.userId))
        .map((p) => ({
          key: nextKey(),
          userId: idOf(p.userId),
          name: p.name,
          amount: Number(p.amount),
          paidAmount: idOf(p.userId) === ownerId ? 0 : paidAmountOf(p),
        })),
    );
    setError(null);
  }, [open, bill, ownerId]);

  // Changed = the fields differ from what the open bill holds (what the effect above loads).
  const changed = useMemo(() => {
    // Before the load effect has filled the fields they hold the last bill's values, not edits.
    if (!open || !bill || loadedFrom !== bill) return false;
    const held = {
      title: bill.title ?? '',
      description: bill.description ?? '',
      items: (bill.items ?? []).map((it) => [it.items, Number(it.price)]),
      total: Number(bill.totalPrice) || '',
      people: bill.participants.filter((p) => idOf(p.userId)).map((p) => [idOf(p.userId), Number(p.amount)]),
    };
    const now = {
      title,
      description,
      items: items.map((i) => [i.items, Number(i.price)]),
      total,
      people: people.map((p) => [p.userId, Number(p.amount)]),
    };
    return isDirty(held, now);
  }, [open, bill, loadedFrom, title, description, items, total, people]);
  useUnsavedGuard(changed);

  // The save button stays in view while the body scrolls; the reason of a refusal must be in view too.
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  // Esc, the backdrop, the X and Cancel all come here; saving closes through onClose directly,
  // and while it runs a close request does nothing (Cancel is disabled then too).
  // A second request while the question is open (a double tap) is ignored, so it asks once.
  const asking = useRef(false);
  const requestClose = async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      if (await askBeforeDiscard({ changed, saving }, EDIT_BILL_DISCARD_QUESTION, confirm)) onClose();
    } finally {
      asking.current = false;
    }
  };

  const itemsTotal = useMemo(() => sum(items.map((i) => i.price)), [items]);
  const effectiveTotal = Number(total) || 0;

  // An equal split is worked out the way the server does it, so the preview is what gets saved.
  const shownAmounts = useMemo(() => {
    if (!isEqual || !bill) return people.map((p) => Number(p.amount) || 0);
    const stored = { total: Number(bill.totalPrice) || 0, people: bill.participants.map((p) => ({ userId: idOf(p.userId), amount: Number(p.amount) || 0 })) };
    return editedEqualShares(effectiveTotal, people.map((p) => p.userId), stored);
  }, [isEqual, bill, people, effectiveTotal]);

  const sharesSum = shownAmounts.reduce((s, v) => s + toSatang(v), 0) / 100;
  const difference = Math.round((effectiveTotal - sharesSum) * 100) / 100;

  const available = users.filter((u) => !people.some((p) => p.userId === u._id));

  const save = async () => {
    if (!bill || saving) return;
    setError(null);
    if (!title.trim()) return refuse('กรุณากรอกชื่อบิล');

    let body: Record<string, unknown>;
    if (fixed) {
      body = { title: title.trim(), description: description.trim() };
    } else {
      const cleanItems = items
        .map((i) => ({ items: i.items.trim(), price: Number(i.price) || 0 }))
        .filter((i) => i.items && i.price > 0);
      if (cleanItems.length === 0) return refuse('ต้องมีรายการอย่างน้อย 1 รายการ');
      if (!(effectiveTotal > 0)) return refuse('ยอดรวมต้องมากกว่า 0');
      if (people.some((p) => !p.userId)) return refuse('เลือกผู้ร่วมบิลให้ครบทุกแถว หรือลบแถวที่ว่างออก');
      if (people.length < 2) return refuse('ต้องมีผู้ร่วมบิลอย่างน้อย 2 คน');
      if (!isEqual && difference !== 0) {
        return refuse(
          difference > 0
            ? `ยอดของแต่ละคนรวมกันยังขาดอีก ${formatAmount(difference)} บาท`
            : `ยอดของแต่ละคนรวมกันเกินยอดบิล ${formatAmount(-difference)} บาท`,
        );
      }
      body = {
        title: title.trim(),
        description: description.trim(),
        items: cleanItems,
        totalPrice: effectiveTotal,
        participants: people.map((p, i) => ({ userId: p.userId, name: p.name.trim(), amount: shownAmounts[i] })),
      };
    }

    setSaving(true);
    try {
      const data = await api<{ bill: EditableBill }>(`/api/bills/${bill._id}`, { method: 'PATCH', json: body });
      onSaved(data.bill);
      toast.ok('บันทึกการแก้ไขแล้ว เพื่อนในบิลได้รับแจ้งแล้ว');
      onClose();
    } catch (e) {
      refuse(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={() => void requestClose()}
      title="แก้ไขบิล"
      size="lg"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className="btn btn-quiet" onClick={() => void requestClose()} disabled={saving}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'กำลังบันทึก…' : 'บันทึก'}
          </button>
        </div>
      }
    >
      {bill ? (
        <div className="space-y-5">
          <div>
            <label className="label" htmlFor="edit-title">
              ชื่อบิล
            </label>
            <input id="edit-title" className="field" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </div>

          {fixed ? (
            <>
              <p className="note note-warn">
                {fixedMoneyNote(fixed, bill.splitType)}
              </p>
              {hasCharges(bill) ? <SettledMoney bill={bill} ownerId={ownerId} /> : null}
            </>
          ) : (
            <>
              <fieldset>
                <legend className="font-display font-semibold text-ink">รายการ</legend>
                <ul className="mt-2 space-y-2">
                  {items.map((it, idx) => (
                    <li key={it.key} className="flex items-center gap-2">
                      <label className="sr-only" htmlFor={`item-${it.key}`}>
                        ชื่อรายการ {idx + 1}
                      </label>
                      <input
                        id={`item-${it.key}`}
                        className="field min-w-0 flex-1"
                        value={it.items}
                        placeholder="ชื่อรายการ"
                        onChange={(e) =>
                          setItems((prev) => prev.map((r) => (r.key === it.key ? { ...r, items: e.target.value } : r)))
                        }
                      />
                      <label className="sr-only" htmlFor={`price-${it.key}`}>
                        ราคา {idx + 1}
                      </label>
                      <MoneyInput
                        id={`price-${it.key}`}
                        className="field amount w-28 text-right"
                        placeholder="0.00"
                        value={it.price}
                        normalize={normalizeMoney}
                        onChange={(e) => {
                          const price = moneyOf(normalizeMoney(e.target.value));
                          setItems((prev) => prev.map((r) => (r.key === it.key ? { ...r, price } : r)));
                        }}
                      />
                      <button
                        type="button"
                        className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-table"
                        aria-label={`ลบรายการ ${it.items || idx + 1}`}
                        onClick={() => setItems((prev) => prev.filter((r) => r.key !== it.key))}
                      >
                        <TrashIcon className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm mt-2"
                  onClick={() => setItems((prev) => [...prev, { key: nextKey(), items: '', price: '' }])}
                >
                  <PlusIcon className="h-5 w-5" aria-hidden="true" />
                  เพิ่มรายการ
                </button>
              </fieldset>

              <div>
                <label className="label" htmlFor="edit-total">
                  ยอดรวมของบิล
                </label>
                <MoneyInput
                  id="edit-total"
                  className="field amount text-right sm:w-48"
                  value={total}
                  normalize={normalizeMoney}
                  onChange={(e) => setTotal(moneyOf(normalizeMoney(e.target.value)))}
                />
                {toSatang(itemsTotal) !== toSatang(effectiveTotal) ? (
                  <p className="hint">
                    รายการรวมกัน {formatAmount(itemsTotal)} บาท ส่วนต่างอาจเป็นค่าบริการหรือส่วนลด{' '}
                    <button type="button" className="font-semibold text-ink underline" onClick={() => setTotal(itemsTotal)}>
                      ใช้ยอดจากรายการ
                    </button>
                  </p>
                ) : null}
              </div>

              <fieldset>
                <legend className="font-display font-semibold text-ink">
                  ผู้ร่วมบิล {isEqual ? <span className="font-sans text-sm font-normal text-ink-soft">(หารเท่ากัน)</span> : null}
                </legend>
                <ul className="mt-2 divide-y divide-line-soft">
                  {people.map((p, idx) => {
                    const isOwnerRow = p.userId === ownerId;
                    // Their money would vanish from the bill with them.
                    const locked = p.paidAmount > 0 || isOwnerRow;
                    return (
                      <li key={p.key} className="flex flex-wrap items-center gap-2 py-2">
                        {p.userId ? (
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-ink">
                              {p.name}
                              {isOwnerRow ? <span className="text-ink-soft"> (คุณ)</span> : null}
                            </span>
                            {p.paidAmount > 0 ? (
                              <span className="text-xs font-semibold text-paid">จ่ายแล้ว {formatAmount(p.paidAmount)}</span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="min-w-0 flex-1">
                            <label className="sr-only" htmlFor={`person-${p.key}`}>
                              เลือกผู้ร่วมบิล
                            </label>
                            <select
                              id={`person-${p.key}`}
                              className="field"
                              value=""
                              onChange={(e) => {
                                const u = users.find((x) => x._id === e.target.value);
                                if (!u) return;
                                setPeople((prev) => prev.map((r) => (r.key === p.key ? { ...r, userId: u._id, name: u.name } : r)));
                              }}
                            >
                              <option value="">เลือกจากเพื่อนและคนที่เคยหารด้วย</option>
                              {available.map((u) => (
                                <option key={u._id} value={u._id}>
                                  {u.name}
                                </option>
                              ))}
                            </select>
                          </span>
                        )}

                        {isEqual ? (
                          <span className="amount w-28 text-right font-semibold">{formatAmount(shownAmounts[idx] ?? 0)}</span>
                        ) : (
                          <>
                            <label className="sr-only" htmlFor={`amount-${p.key}`}>
                              ยอดของ {p.name || `แถว ${idx + 1}`}
                            </label>
                            <MoneyInput
                              id={`amount-${p.key}`}
                              className="field amount w-28 text-right"
                              value={p.amount}
                              aria-describedby={p.paidAmount > 0 ? `change-${p.key}` : undefined}
                              normalize={normalizeMoney}
                              onChange={(e) => {
                                const amount = moneyOf(normalizeMoney(e.target.value));
                                setPeople((prev) => prev.map((r) => (r.key === p.key ? { ...r, amount } : r)));
                              }}
                            />
                          </>
                        )}

                        <button
                          type="button"
                          className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-table disabled:invisible"
                          aria-label={`นำ ${p.name || `แถว ${idx + 1}`} ออกจากบิล`}
                          disabled={locked}
                          onClick={() => setPeople((prev) => prev.filter((r) => r.key !== p.key))}
                        >
                          <TrashIcon className="h-5 w-5" aria-hidden="true" />
                        </button>

                        {p.paidAmount > 0 ? (
                          <p id={`change-${p.key}`} className="basis-full pr-13 text-right text-sm font-medium text-ink" aria-live="polite">
                            {editedShareText(shareMoney({ amount: shownAmounts[idx], paidAmount: p.paidAmount }))}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {available.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm mt-1"
                    onClick={() => setPeople((prev) => [...prev, { key: nextKey(), userId: '', name: '', amount: '', paidAmount: 0 }])}
                  >
                    <PlusIcon className="h-5 w-5" aria-hidden="true" />
                    เพิ่มคน
                  </button>
                ) : null}

                {!isEqual ? (
                  <p className={`mt-2 text-sm ${difference === 0 ? 'text-paid' : 'text-owe'}`} aria-live="polite">
                    {difference === 0
                      ? 'ยอดของทุกคนรวมกันเท่ากับยอดบิลแล้ว'
                      : difference > 0
                        ? `ยังไม่ได้แบ่งอีก ${formatAmount(difference)} บาท`
                        : `แบ่งเกินยอดบิล ${formatAmount(-difference)} บาท`}
                  </p>
                ) : null}
              </fieldset>
            </>
          )}

          <div>
            <label className="label" htmlFor="edit-note">
              หมายเหตุ
            </label>
            <textarea
              id="edit-note"
              className="field"
              rows={3}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {error ? (
            <p ref={errorRef} className="note note-error" role="alert">
              {error.text}
            </p>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}
