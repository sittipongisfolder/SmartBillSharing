"use client";

// The switch under the Bill total that rounds every Share but the Owner's to
// whole baht. The whole row is the button, so it is tapped anywhere on its text.

export function WholeBahtSwitch({
  on,
  toZero,
  invalid,
  onChange,
}: {
  on: boolean;
  /** The people whose Share the rounding took to 0. */
  toZero: string[];
  /** Rounding leaves no bill: the sentence under the switch says why. */
  invalid: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="mt-3 border-t border-line-soft pt-1">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-describedby={invalid ? "err-wholeBaht" : undefined}
        className="-mx-1 flex min-h-11 w-[calc(100%+0.5rem)] items-center justify-between gap-3 rounded-lg px-1 py-2 text-left"
        onClick={() => onChange(!on)}
      >
        <span className="min-w-0">
          <span className="block font-medium">ปัดยอดเป็นบาทเต็ม</span>{" "}
          <span className="block text-sm text-ink-soft">เจ้าของบิลรับส่วนต่าง ยอดรวมบิลเท่าเดิม</span>
        </span>
        <span className={`inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors ${on ? "bg-ink" : "bg-line"}`} aria-hidden="true">
          <span className={`h-6 w-6 rounded-full bg-white shadow transition-transform ${on ? "translate-x-7" : "translate-x-1"}`} />
        </span>
      </button>
      <p role="status" className={toZero.length > 0 ? "mt-1 text-sm text-saffron-deep wrap-anywhere" : ""}>
        {toZero.length > 0 ? `${toZero.join(", ")} ไม่ต้องจ่าย เพราะยอดไม่ถึงครึ่งบาท ปัดแล้วเป็น 0 บาท` : ""}
      </p>
    </div>
  );
}
