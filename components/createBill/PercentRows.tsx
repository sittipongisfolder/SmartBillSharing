"use client";

// Section 4 of the percent split: a bar, one card per person with a percent
// field and a baht field (the last typed one is kept), the 10 to 100 presets for
// the person being edited, and "เติมส่วนที่เหลือ" on a row. Every figure comes from
// percentView, the same numbers the saved bill carries.
import { useState, type Dispatch } from "react";
import { Avatar } from "@/components/ui/Bits";
import { formatAmount } from "@/lib/money";
import type { FormAction } from "@/lib/createBill/formState";
import type { PercentView } from "@/lib/createBill/percentRows";
import { MoneyField } from "./kit";

const PRESETS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const BAR_COLORS = ["var(--color-ink)", "var(--color-ink-soft)", "var(--color-ink-faint)", "color-mix(in srgb, var(--color-ink-faint) 50%, white)"];

export function PercentRows({
  view,
  total,
  invalid,
  dispatch,
}: {
  view: PercentView;
  total: number;
  /** Whether a refusal about the rows is showing, to mark the fields. */
  invalid: boolean;
  dispatch: Dispatch<FormAction>;
}) {
  // The person whose field was touched last: only that card shows the presets.
  const [focused, setFocused] = useState("");
  const summary =
    total <= 0
      ? "ใส่รายการและราคาก่อน"
      : view.gap > 0
        ? `แบ่งแล้ว ${view.shared}% · ยังไม่ได้แบ่ง ${formatAmount(view.gap)} ฿`
        : view.gap < 0
          ? `แบ่งเกินยอดบิล ${formatAmount(-view.gap)} ฿`
          : "แบ่งครบ 100% เท่ายอดบิลแล้ว";

  return (
    <div>
      <div className="flex h-3 overflow-hidden rounded-full bg-table" role="img" aria-label={summary}>
        {view.rows.map((row, i) => (
          <i key={row.localId} style={{ width: `${Math.min(row.percent, 100)}%`, background: BAR_COLORS[i % BAR_COLORS.length] }} />
        ))}
      </div>
      <p className={`mt-2 text-sm ${view.gap === 0 && total > 0 ? "font-semibold text-paid" : view.gap < 0 ? "font-semibold text-owe" : "text-ink-soft"}`} data-testid="percent-summary">
        {summary}
      </p>
      <ul className="mt-3 space-y-3">
        {view.rows.map((row) => (
          <li key={row.localId} className="panel p-3" onFocusCapture={(e) => {
              // Only a field opens the presets: a link or chip taking focus must not move what the person is about to tap.
              if (e.target instanceof HTMLInputElement) setFocused(row.localId);
            }}>
            <div className="flex items-center gap-2">
              <Avatar name={row.name || "?"} size="sm" />
              <span className="min-w-0 flex-1 truncate font-medium">{row.name || "กำลังโหลด..."}</span>
              <span className="amount font-semibold" data-testid={`share-${row.localId}`}>
                {formatAmount(row.amount)} ฿
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`pct-${row.localId}`} className="label">
                  เปอร์เซ็นต์
                </label>
                <MoneyField
                  id={`pct-${row.localId}`}
                  label={`เปอร์เซ็นต์ของ ${row.name}`}
                  suffix="%"
                  value={row.percentField}
                  derived={row.percentDerived}
                  invalid={invalid}
                  onText={(text) => dispatch({ type: "typePercent", localId: row.localId, text })}
                />
              </div>
              <div>
                <label htmlFor={`amt-${row.localId}`} className="label">
                  จำนวนเงิน
                </label>
                <MoneyField
                  id={`amt-${row.localId}`}
                  label={`จำนวนเงินของ ${row.name}`}
                  value={row.amountField}
                  derived={row.amountDerived}
                  invalid={invalid}
                  onText={(text) => dispatch({ type: "typeAmount", localId: row.localId, text })}
                />
              </div>
            </div>
            {focused === row.localId ? (
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={`เปอร์เซ็นต์สำเร็จรูปของ ${row.name}`}>
                {PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`min-h-11 min-w-11 rounded-full border-[1.5px] px-3 text-sm font-semibold ${
                      row.percentField === n ? "border-ink bg-ink text-white" : "border-line bg-paper text-ink"
                    }`}
                    onClick={() => dispatch({ type: "typePercent", localId: row.localId, text: String(n) })}
                  >
                    {n}%
                  </button>
                ))}
              </div>
            ) : null}
            {row.fill ? (
              <button
                type="button"
                className="mt-1 min-h-11 text-sm font-semibold text-saffron-deep underline"
                onClick={() => dispatch({ type: "fillRemainder", localId: row.localId })}
              >
                เติมส่วนที่เหลือ {formatAmount(view.gap)} ฿ ({row.fill.percent}%)
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
