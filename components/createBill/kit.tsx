"use client";

// The create-bill form's small parts: money field, quantity stepper, step
// header, type switch and the bottom bar. Each tappable element is 44 px or more.
import type { ReactNode } from "react";
import { MinusIcon, PlusIcon } from "@heroicons/react/24/outline";
import MoneyInput from "@/components/MoneyInput";
import { normalizeMoneyText } from "@/lib/money";
import type { SplitType } from "@/lib/createBill";
import { SPLIT_TYPE_ORDER, splitTypeLabel } from "@/lib/labels";

/** A money field: 48 px, right-aligned, tabular figures, "฿" inside, decimal keypad. */
export function MoneyField({
  id,
  label,
  value,
  onText,
  invalid,
  suffix = "฿",
  describedBy,
  derived,
  normalize = normalizeMoneyText,
}: {
  id: string;
  label: string;
  value: number | "";
  /** The text the field now holds, kept to digits and two decimals. */
  onText: (text: string) => void;
  invalid?: boolean;
  suffix?: string;
  describedBy?: string;
  /** The value shown was worked out, not typed: typing replaces it. */
  derived?: boolean;
  /** What the field keeps of a typed text, when it is stricter than money. */
  normalize?: (raw: string) => string;
}) {
  return (
    <div className="relative">
      <MoneyInput
        id={id}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        value={value}
        derived={derived}
        normalize={normalize}
        onChange={(e) => onText(normalize(e.target.value))}
        placeholder="0.00"
        className="field amount min-h-12 pr-9 text-right text-lg"
      />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-soft" aria-hidden="true">
        {suffix}
      </span>
    </div>
  );
}

/** − / + for a small whole number, never below 1. */
export function QtyStepper({ value, onChange, label }: { value: number; onChange: (next: number) => void; label: string }) {
  const btn = "grid h-12 w-11 place-items-center text-ink hover:bg-table disabled:opacity-40";
  return (
    <div className="inline-flex items-stretch overflow-hidden rounded-[var(--radius-control)] border-[1.5px] border-line" role="group" aria-label={label}>
      <button type="button" className={btn} disabled={value <= 1} onClick={() => onChange(value - 1)} aria-label="ลดจำนวน">
        <MinusIcon className="h-5 w-5" aria-hidden="true" />
      </button>
      <span className="amount grid min-w-10 place-items-center px-1 text-base font-semibold" aria-live="polite">
        {value}
      </span>
      <button type="button" className={btn} disabled={value >= 9999} onClick={() => onChange(value + 1)} aria-label="เพิ่มจำนวน">
        <PlusIcon className="h-5 w-5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** A numbered section heading. */
export function StepHeader({ n, title, aside, done }: { n: number; title: string; aside?: ReactNode; done?: boolean }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <span
        className={`grid h-7 w-7 place-items-center rounded-full font-display text-sm font-bold text-white ${done ? "bg-paid" : "bg-ink"}`}
        aria-hidden="true"
      >
        {done ? "✓" : n}
      </span>
      <h2 className="font-display text-lg font-bold text-ink">{title}</h2>
      {aside ? <span className="ml-auto text-sm text-ink-soft">{aside}</span> : null}
    </div>
  );
}

/** One choice out of a few, side by side. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-table p-1" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={`min-h-11 rounded-lg px-1 font-display text-[0.9375rem] font-semibold ${
            value === option.value ? "bg-paper text-ink shadow-sm" : "text-ink-soft"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const TYPE_OPTIONS = SPLIT_TYPE_ORDER.map((type) => ({ value: type, label: splitTypeLabel(type) }));

/** Changes the way of splitting; nothing typed is lost. */
export function TypeSwitch({ value, onChange }: { value: SplitType; onChange: (t: SplitType) => void }) {
  return <Segmented label="วิธีหาร" options={TYPE_OPTIONS} value={value} onChange={onChange} />;
}

/** The bottom bar: the bill total, the one status pill and the save button, always in view. From 1024 px it is a card in the pinned summary column. */
export function SummaryBar({
  total,
  pill,
  note,
  saving,
  busy,
  onSave,
}: {
  total: string;
  pill: { tone: "ok" | "wait" | "bad"; text: string };
  /** One short line under the pill that says why, when it needs saying. */
  note?: string;
  saving: boolean;
  /** The receipt is being read, or an invite is saving the draft: saving waits for it. */
  busy?: boolean;
  onSave: () => void;
}) {
  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper pb-[env(safe-area-inset-bottom,0px)] lg:static lg:z-auto lg:mt-3 lg:rounded-[var(--radius-control)] lg:border lg:pb-0"
      data-testid="summary-bar"
    >
      <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-2 lg:max-w-none lg:py-3">
        <div className="min-w-0 flex-1">
          <p className="flex items-baseline justify-between gap-2 text-sm text-ink-soft">
            ยอดรวมบิล
            <span className="amount text-lg font-bold text-ink">{total} ฿</span>
          </p>
          <p
            className={`mt-0.5 inline-block max-w-full truncate rounded-full px-2.5 py-0.5 text-sm font-semibold ${
              pill.tone === "ok" ? "bg-paid-wash text-paid" : pill.tone === "bad" ? "bg-owe-wash text-owe" : "bg-saffron-wash text-saffron-deep"
            }`}
            role="status"
          >
            {pill.tone === "ok" ? "✓ " : ""}
            {pill.text}
          </p>
          {note ? <p className="mt-0.5 text-xs leading-snug text-ink-soft">{note}</p> : null}
        </div>
        <button type="button" className="btn btn-primary min-h-12 px-5" onClick={onSave} disabled={saving || busy}>
          {saving ? "กำลังบันทึก..." : "บันทึกบิล"}
        </button>
      </div>
    </div>
  );
}
