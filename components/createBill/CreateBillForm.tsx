"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { CheckIcon, LinkIcon, PlusIcon, TrashIcon, UserPlusIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { Avatar, EmptyState } from "@/components/ui/Bits";
import { Leader, Receipt } from "@/components/ui/Receipt";
import { formatAmount, parseMoney } from "@/lib/money";
import { DRAFT_EXPIRY_LINE, isSelectableParticipant, lineTotal, quantity, waitingGuests, type Problem, type SplitType } from "@/lib/createBill";
import { useCreateBill } from "@/lib/createBill/useCreateBill";
import { MoneyField, QtyStepper, StepHeader, SummaryBar, TypeSwitch } from "./kit";
import { PeopleSheet } from "./PeopleSheet";
import { PercentRows } from "./PercentRows";
import { AssignChips } from "./AssignChips";
import { percentView } from "@/lib/createBill/percentRows";
import { ReceiptCard } from "./ReceiptCard";
import { OcrReviewSheet } from "./OcrReviewSheet";
import { ImageZoomModal } from "@/components/ImageZoomModal";
import type { PickMode } from "@/lib/createBill/receiptStep";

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
  const { state, receiptStep, derived, problems, refusal, saving, contactsFailed, draftBillId, inviteLinks, copied, inviting, inviteNote, dismissRefusal, actions } =
    useCreateBill(initialType);
  const { dispatch } = actions;
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState(false);
  const openPicker = useRef<((mode: PickMode) => void) | null>(null);
  const { card, held, review, photoUrl } = receiptStep;
  const { total, computed, pill, contacts, meId } = derived;
  const missingNote = "ใส่เปอร์เซ็นต์หรือจำนวนเงินให้ครบทุกคน";

  const changeType = (t: SplitType) => {
    dispatch({ type: "setSplitType", splitType: t });
    // The address follows the choice; replaceState adds no history entry.
    const url = new URL(window.location.href);
    url.searchParams.set("type", t);
    window.history.replaceState(window.history.state, "", url);
  };

  const usedIds = new Set(state.participants.filter((p) => p.userId).map((p) => p.userId as string));
  const named = state.participants.filter((p) => p.name.trim());
  const byItem = state.splitType === "personal";
  const people = state.participants.filter(isSelectableParticipant);
  const ownerKey = state.ownerKey ?? state.participants[0]?.localId ?? "";

  return (
    <div className="mx-auto max-w-2xl px-4 pb-44 pt-3 text-ink lg:grid lg:max-w-[1100px] lg:grid-cols-[minmax(0,660px)_380px] lg:items-start lg:gap-x-8 lg:px-6 lg:pb-10">
      <div className="min-w-0">
      <div className="mb-3 flex items-center gap-2">
        <Link href="/open-bill" className="-ml-2 grid h-11 w-11 place-items-center rounded-lg text-ink-soft hover:bg-table" aria-label="ออกจากหน้านี้">
          <XMarkIcon className="h-6 w-6" aria-hidden="true" />
        </Link>
        <h1 className="font-display text-xl font-bold">สร้างบิลใหม่</h1>
        {draftBillId ? (
          <span className="ml-auto rounded-full bg-saffron-wash px-3 py-1 text-sm font-semibold text-saffron-deep">ฉบับร่าง</span>
        ) : null}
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

      {problems.length > 0 || refusal ? (
        <div className="note note-error mt-4" role="alert" id="problem-summary">
          <p className="font-semibold">
            {refusal ? refusal.text : `ยังบันทึกไม่ได้ มี ${problems.length} เรื่องที่ต้องแก้`}
          </p>
          {refusal?.restartable ? (
            <div className="mt-3 flex gap-2">
              <button type="button" className="btn btn-primary min-h-12 flex-1" onClick={actions.restart}>
                เริ่มใหม่ (เก็บรายการไว้)
              </button>
              <button type="button" className="btn btn-quiet min-h-12 flex-1" onClick={dismissRefusal}>
                ปิด
              </button>
            </div>
          ) : null}
          {problems.length > 0 && !refusal ? (
            <ul className="mt-1 list-disc pl-5">
              {problems.map((p) => (
                <li key={p.message}>{p.message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <section className="mt-6" aria-labelledby="s1">
        <StepHeader n={1} title="ใบเสร็จและชื่อบิล" done={card.phase === "done"} />
        <ReceiptCard
          card={card}
          held={held}
          photoUrl={photoUrl}
          onChoose={(file, mode) => void receiptStep.actions.choose(file, mode)}
          onManual={receiptStep.actions.manual}
          onView={() => setViewing(true)}
          openPicker={openPicker}
        />
        <div id="field-title" className="mt-3">
          <label htmlFor="bill-title" className="label">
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
        {inviteNote && waitingGuests(state.participants) > 0 ? (
          <p className="note note-ok mb-2 break-all text-sm" role="status">
            {inviteNote}
          </p>
        ) : null}
        <ul className="panel divide-y divide-line-soft">
          {state.participants.map((p, index) => (
            <li key={p.localId} className="flex min-h-[3.75rem] items-center gap-2 px-3">
              <Avatar name={p.name || "?"} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name || "กำลังโหลด..."}</span>
                {index === 0 ? <span className="text-xs text-saffron-deep">เจ้าของบิล</span> : null}
                {p.kind === "guest_placeholder" ? <span className="text-xs text-saffron-deep">รอเชิญ</span> : null}
                {p.kind === "guest" ? <span className="text-xs text-paid">เข้าร่วม</span> : null}
              </span>
              {p.kind === "guest_placeholder" ? (
                <button
                  type="button"
                  className="btn btn-quiet min-h-11 shrink-0 px-3 text-sm"
                  disabled={inviting !== ""}
                  onClick={() => void actions.invite(p.localId)}
                >
                  {copied === p.localId ? <CheckIcon className="h-5 w-5" aria-hidden="true" /> : <LinkIcon className="h-5 w-5" aria-hidden="true" />}
                  {copied === p.localId ? "คัดลอกแล้ว" : inviteLinks[p.localId] ? "คัดลอกลิงก์" : inviting === p.localId ? "กำลังสร้าง..." : "เชิญ"}
                </button>
              ) : null}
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
        {draftBillId ? <p className="mt-2 text-sm text-ink-soft">{DRAFT_EXPIRY_LINE}</p> : null}
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="btn btn-quiet" onClick={() => setAdding(true)}>
            <PlusIcon className="h-5 w-5" aria-hidden="true" />
            เพิ่มเพื่อน
          </button>
          <button type="button" className="btn btn-quiet" onClick={actions.addGuest}>
            <UserPlusIcon className="h-5 w-5" aria-hidden="true" />
            เพิ่ม Guest
          </button>
        </div>
        <FieldErrors problems={problems} field="participants" />
      </section>

      <section className="mt-6" id="field-items">
        <StepHeader n={3} title={byItem ? "รายการ ใครกิน และยอดรวม" : "รายการและยอดรวม"} />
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
              {byItem ? <AssignChips row={row} index={index} people={people} ownerKey={ownerKey} dispatch={dispatch} /> : null}
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-quiet mt-3" onClick={() => dispatch({ type: "addItem", id: actions.newId() })}>
          <PlusIcon className="h-5 w-5" aria-hidden="true" />
          เพิ่มรายการ
        </button>
        <FieldErrors problems={problems} field="items" />
        {byItem && computed.unassigned.count > 0 ? (
          <p className="note note-warn mt-3 text-sm" role="status" data-testid="unassigned-warning">
            ยังมี {computed.unassigned.count} รายการที่ยังไม่ได้เลือกคน ({formatAmount(computed.unassigned.amount)} ฿) รายการเหล่านี้จะนับเป็นของคุณ (เจ้าของบิล)
          </p>
        ) : null}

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
            derived={!total.typed}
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

      {state.splitType === "percentage" ? (
        <section className="mt-6" id="field-percent" aria-label="แบ่งยอดตามสัดส่วน">
          <StepHeader n={4} title={`แบ่งยอด ${formatAmount(total.total)} ฿`} />
          <div id="field-shares">
            <PercentRows
              view={percentView(state)}
              total={total.total}
              invalid={problems.some((p) => p.field === "percent" || p.field === "shares")}
              dispatch={dispatch}
            />
          </div>
          <FieldErrors problems={problems} field="percent" />
          <FieldErrors problems={problems} field="shares" />
        </section>
      ) : null}

      </div>

      {/* One element for both widths: after the form on a phone, a pinned column beside it from 1024 px. */}
      <aside className="lg:sticky lg:top-20" aria-label="สรุปและบันทึก">
      <section className="mt-6 lg:mt-3" aria-label="สรุปใครจ่ายเท่าไร">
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
            {byItem && computed.total.typed ? (
              <p className="text-center text-sm text-ink-soft" data-testid="service-line">
                ยอดข้างบนรวม{computed.total.difference > 0 ? "ค่าบริการ/VAT" : "ส่วนลด"} {formatAmount(Math.abs(computed.total.difference))} ฿ แล้ว (แบ่งตามสัดส่วนที่แต่ละคนสั่ง)
              </p>
            ) : null}
          </div>
        </Receipt>
      </section>

      <SummaryBar
        total={formatAmount(total.total)}
        pill={pill}
        note={
          waitingGuests(state.participants) > 0
            ? "เปิดบิลได้เมื่อ Guest ทุกคนเข้าร่วม หรือนำช่องที่ไม่ใช้ออก"
            : state.splitType === "percentage" && computed.percentMissing && pill.text !== missingNote
              ? missingNote
              : undefined
        }
        saving={saving}
        busy={card.phase === "reading"}
        onSave={() => void actions.save()}
      />
      </aside>

      {review ? (
        <OcrReviewSheet
          key={review.pick}
          read={review.read}
          fileName={review.fileName}
          imageUrl={photoUrl}
          newId={actions.newId}
          onAccept={receiptStep.actions.accept}
          onReject={receiptStep.actions.reject}
          onRetry={() => {
            receiptStep.actions.reject();
            openPicker.current?.("scan");
          }}
        />
      ) : null}
      <ImageZoomModal isOpen={viewing} imageUrl={photoUrl || null} title="รูปใบเสร็จ" onClose={() => setViewing(false)} />

      <PeopleSheet
        open={adding}
        onClose={() => setAdding(false)}
        contacts={contacts}
        contactsLoading={contacts.length === 0 && !contactsFailed}
        usedUserIds={usedIds}
        meId={meId}
        onAdd={actions.addFriend}
      />
    </div>
  );
}
