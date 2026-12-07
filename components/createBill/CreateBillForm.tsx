"use client";

import { useState } from "react";
import Link from "next/link";
import { PlusIcon, TrashIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { Avatar, EmptyState } from "@/components/ui/Bits";
import { Leader, Receipt } from "@/components/ui/Receipt";
import { Sheet } from "@/components/ui/Sheet";
import { formatAmount, parseMoney } from "@/lib/money";
import { lineTotal, quantity, type Problem, type SplitType } from "@/lib/createBill";
import { useCreateBill } from "@/lib/createBill/useCreateBill";
import { MoneyField, QtyStepper, StepHeader, SummaryBar, TypeSwitch } from "./kit";

function FieldErrors({ problems, field }: { problems: Problem[]; field: string }) {
  const mine = problems.filter((p) => p.field === field);
  if (mine.length === 0) return null;
  return (
    <div id={`err-${field}`}>
      {mine.map((p) => (
        <p key={p.message} className="error-text">
          {p.message}
        </p>
      ))}
    </div>
  );
}

export default function CreateBillForm({ initialType }: { initialType: SplitType }) {
  const { state, derived, problems, serverError, saving, contactsFailed, actions } = useCreateBill(initialType);
  const { dispatch } = actions;
  const [adding, setAdding] = useState(false);
  const { total, computed, pill, contacts, meId } = derived;

  const changeType = (t: SplitType) => {
    dispatch({ type: "setSplitType", splitType: t });
    // The address follows the choice; replaceState adds no history entry.
    const url = new URL(window.location.href);
    url.searchParams.set("type", t);
    window.history.replaceState(window.history.state, "", url);
  };

  const usedIds = new Set(state.participants.filter((p) => p.userId).map((p) => p.userId as string));
  const available = contacts.filter((c) => c._id !== meId && !usedIds.has(c._id));
  const named = state.participants.filter((p) => p.name.trim());

  return (
    <div className="mx-auto max-w-2xl px-4 pb-44 pt-3 text-ink">
      <div className="mb-3 flex items-center gap-2">
        <Link href="/open-bill" className="-ml-2 grid h-11 w-11 place-items-center rounded-lg text-ink-soft hover:bg-table" aria-label="ออกจากหน้านี้">
          <XMarkIcon className="h-6 w-6" aria-hidden="true" />
        </Link>
        <h1 className="font-display text-xl font-bold">สร้างบิลใหม่</h1>
      </div>

      <TypeSwitch value={state.splitType} onChange={changeType} />

      {contactsFailed ? (
        <div className="note note-error mt-4" role="alert">
          <p className="font-semibold">โหลดรายชื่อของคุณไม่สำเร็จ จึงยังบันทึกบิลไม่ได้</p>
          <button type="button" className="btn btn-quiet btn-sm mt-2" onClick={actions.retryContacts}>
            ลองใหม่
          </button>
        </div>
      ) : null}

      {problems.length > 0 || serverError ? (
        <div className="note note-error mt-4" role="alert" id="problem-summary">
          <p className="font-semibold">
            {serverError ? serverError : `ยังบันทึกไม่ได้ มี ${problems.length} เรื่องที่ต้องแก้`}
          </p>
          {problems.length > 0 && !serverError ? (
            <ul className="mt-1 list-disc pl-5">
              {problems.map((p) => (
                <li key={p.message}>{p.message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <section className="mt-6" aria-labelledby="s1">
        <StepHeader n={1} title="ชื่อบิล" />
        <div id="field-title">
          <label htmlFor="bill-title" className="label sr-only">
            ชื่อบิล
          </label>
          <input
            id="bill-title"
            className="field"
            placeholder="เช่น เลี้ยงข้าวทีมงาน"
            value={state.title}
            aria-invalid={problems.some((p) => p.field === "title") || undefined}
            onChange={(e) => dispatch({ type: "setTitle", title: e.target.value })}
          />
        </div>
        <FieldErrors problems={problems} field="title" />
      </section>

      <section className="mt-6" id="field-participants">
        <StepHeader n={2} title="ใครอยู่ในบิลนี้" aside={`${named.length} คน`} />
        <ul className="panel divide-y divide-line-soft">
          {state.participants.map((p, index) => (
            <li key={p.localId} className="flex min-h-[3.75rem] items-center gap-3 px-3">
              <Avatar name={p.name || "?"} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name || "กำลังโหลด..."}</span>
                {index === 0 ? <span className="text-xs text-saffron-deep">เจ้าของบิล</span> : null}
              </span>
              {index > 0 ? (
                <button
                  type="button"
                  className="grid h-11 w-11 place-items-center rounded-lg text-ink-soft hover:bg-table"
                  aria-label={`เอา ${p.name} ออก`}
                  onClick={() => dispatch({ type: "removePerson", localId: p.localId })}
                >
                  <XMarkIcon className="h-5 w-5" aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-quiet mt-2" onClick={() => setAdding(true)}>
          <PlusIcon className="h-5 w-5" aria-hidden="true" />
          เพิ่มเพื่อน
        </button>
        <FieldErrors problems={problems} field="participants" />
      </section>

      <section className="mt-6" id="field-items">
        <StepHeader n={3} title="รายการและยอดรวม" />
        <ul className="space-y-3">
          {state.items.map((row, index) => (
            <li key={row.id} className="panel p-3">
              <div className="flex items-center gap-2">
                <input
                  className="field flex-1"
                  aria-label={`ชื่อรายการที่ ${index + 1}`}
                  placeholder="ชื่อรายการ เช่น ข้าวผัดกุ้ง"
                  value={row.name}
                  onChange={(e) => dispatch({ type: "updateItem", id: row.id, patch: { name: e.target.value } })}
                />
                <button
                  type="button"
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-table"
                  aria-label={`ลบรายการที่ ${index + 1}`}
                  onClick={() => dispatch({ type: "removeItem", id: row.id })}
                >
                  <TrashIcon className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
              <div className="mt-2 grid grid-cols-[auto_1fr] items-center gap-3">
                <QtyStepper
                  label={`จำนวนรายการที่ ${index + 1}`}
                  value={quantity(row.qty)}
                  onChange={(n) => dispatch({ type: "updateItem", id: row.id, patch: { qty: String(n) } })}
                />
                <MoneyField
                  id={`item-price-${index}`}
                  label={`ราคาต่อหน่วยรายการที่ ${index + 1}`}
                  value={row.price === "" ? "" : parseMoney(row.price) || 0}
                  onText={(text) => dispatch({ type: "updateItem", id: row.id, patch: { price: text } })}
                />
              </div>
              <p className="mt-2 flex justify-between text-sm text-ink-soft">
                รวมรายการนี้
                <span className="amount font-semibold text-ink">{formatAmount(lineTotal(row))} ฿</span>
              </p>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-quiet mt-3" onClick={() => dispatch({ type: "addItem", id: actions.newId() })}>
          <PlusIcon className="h-5 w-5" aria-hidden="true" />
          เพิ่มรายการ
        </button>
        <FieldErrors problems={problems} field="items" />

        <div className="panel mt-4 p-3" id="field-total">
          <p className="flex justify-between text-sm text-ink-soft">
            รวมจากรายการ
            <span className="amount">{formatAmount(total.itemsSum)} ฿</span>
          </p>
          <label htmlFor="total-field" className="label mt-2">
            ยอดรวมบิล
          </label>
          <MoneyField
            id="total-field"
            label="ยอดรวมบิล"
            value={total.total > 0 ? total.total : ""}
            invalid={problems.some((p) => p.field === "total")}
            onText={(text) => dispatch({ type: "typeTotal", value: parseMoney(text) || 0 })}
          />
          {total.typed ? (
            <p className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-saffron-deep">
              <span>
                ต่างจากรายการ {total.difference > 0 ? "+" : "−"}
                {formatAmount(Math.abs(total.difference))} ฿ (ค่าบริการ/VAT)
              </span>
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => dispatch({ type: "useItemsTotal" })}>
                ใช้ยอดรวมรายการ
              </button>
            </p>
          ) : null}
          <FieldErrors problems={problems} field="total" />
        </div>
        <FieldErrors problems={problems} field="split" />

        <label htmlFor="bill-desc" className="label mt-4">
          รายละเอียดเพิ่มเติม
        </label>
        <textarea
          id="bill-desc"
          className="field"
          rows={2}
          value={state.description}
          onChange={(e) => dispatch({ type: "setDescription", description: e.target.value })}
        />
      </section>

      <section className="mt-6" aria-label="สรุปใครจ่ายเท่าไร">
        <Receipt className="px-1">
          <div className="space-y-2 px-4 pb-3 pt-4">
            <h2 className="text-center font-display font-bold">สรุป ใครจ่ายเท่าไร</h2>
            {computed.rows.length === 0 ? (
              <EmptyState title="ยังไม่มีผู้เข้าร่วม" />
            ) : (
              computed.rows.map((row) => <Leader key={row.participant.localId} label={row.participant.name} amount={row.amount} />)
            )}
            <hr className="perforation" />
            <Leader label="รวม" amount={computed.total.total} strong />
          </div>
        </Receipt>
      </section>

      <SummaryBar total={formatAmount(total.total)} pill={pill} saving={saving} onSave={() => void actions.save()} />

      <Sheet open={adding} onClose={() => setAdding(false)} title="เพิ่มเพื่อน" footer={<button type="button" className="btn btn-quiet btn-block" onClick={() => setAdding(false)}>เสร็จ</button>}>
        <p className="mb-2 text-sm font-semibold">เพื่อนและคนที่เคยหารด้วย ({available.length})</p>
        {available.length === 0 ? (
          <p className="py-4 text-center text-ink-soft">
            {contacts.length <= 1 ? "ยังไม่มีเพื่อน" : "เพิ่มเพื่อนทุกคนแล้ว"}
          </p>
        ) : (
          <ul className="space-y-1">
            {available.map((c) => (
              <li key={c._id} className="flex min-h-[3.75rem] items-center gap-3 rounded-lg px-1">
                <Avatar name={c.name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{c.name}</span>
                  <span className="block truncate text-xs text-ink-soft">{c.email}</span>
                </span>
                <button type="button" className="btn btn-quiet min-h-11" onClick={() => actions.addFriend(c)}>
                  เพิ่ม
                </button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
    </div>
  );
}
