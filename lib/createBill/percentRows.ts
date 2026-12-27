// What the percent section draws: for every person the two fields (percent and
// baht), what is still to share and the one-tap remainder. Pure: the figures come
// from computeBill, so the screen and the saved bill cannot disagree.
import { addSatang, fromSatang, percentOfSatang, toSatang } from "@/lib/money";
import { computeBill } from "./shares";
import type { BillInput, PercentEntry } from "./types";

export type PercentRowView = {
  localId: string;
  name: string;
  /** The row's share as saved (what the heading of the row shows). */
  amount: number;
  percent: number;
  /** What each field shows: the typed one as typed, the other one derived; "" when nothing is there to show. */
  percentField: number | "";
  amountField: number | "";
  /** Whether a field's value was worked out (not typed by the person): typing into it replaces it. */
  percentDerived: boolean;
  amountDerived: boolean;
  /** The remainder this row could take: its new amount and the part of the bill that is. */
  fill: { amount: number; percent: number } | null;
};

export type PercentView = {
  rows: PercentRowView[];
  /** Still to share (positive) or over (negative), after the rounding allowance. */
  gap: number;
  /** The part of the bill shared so far, in percent to two decimals (the bar's label). */
  shared: number;
};

function typedValue(entry: PercentEntry | undefined): boolean {
  if (!entry) return false;
  return entry.mode === "amount" ? typeof entry.amount === "number" && entry.amount > 0 : typeof entry.percent === "number" && entry.percent > 0;
}

export function percentView(input: BillInput): PercentView {
  const computed = computeBill(input);
  const totalSatang = toSatang(computed.total.total);
  const anyTyped = computed.rows.some((row) => typedValue(input.percent[row.participant.localId]) || input.percent[row.participant.localId]?.required);
  const gap = computed.percentGap;

  const rows = computed.rows.map((row): PercentRowView => {
    const id = row.participant.localId;
    const entry = input.percent[id];
    const percent = row.percent ?? 0;
    const derived = typedValue(entry) || !anyTyped;
    const typedPercent = entry?.mode === "percent" && entry.percent !== "";
    const typedAmount = entry?.mode === "amount" && entry.amount !== "";
    const percentField = typedPercent ? entry.percent : derived ? percent : "";
    const amountField = typedAmount ? entry.amount : derived ? row.amount : "";
    return {
      localId: id,
      name: row.participant.name,
      amount: row.amount,
      percent,
      percentField,
      amountField,
      percentDerived: percentField !== "" && !typedPercent,
      amountDerived: amountField !== "" && !typedAmount,
      fill:
        gap > 0
          ? {
              amount: fromSatang(addSatang(toSatang(row.amount), toSatang(gap))),
              percent: percentOfSatang(toSatang(gap), totalSatang),
            }
          : null,
    };
  });

  const sharedSatang = addSatang(...computed.rows.map((row) => toSatang(row.amount)));
  return { rows, gap, shared: percentOfSatang(sharedSatang, totalSatang) };
}
