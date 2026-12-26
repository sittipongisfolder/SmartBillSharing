// The Charge lines of a stored bill as the screens list them (spec #86). Safe in
// the browser: lib/billCharges.ts, which settles the money, reads the database.

import type { StoredChargeLine, StoredParts } from "@/lib/billCharges";
import { addSatang, fromSatang, moneyInSatang } from "@/lib/money";

/** The fields of a stored line that a screen reads. */
export type ShownChargeLine = Pick<StoredChargeLine, "kind" | "name" | "value" | "unit" | "amount">;

/** One printed line: what it is and what it adds, or takes off when negative. */
type MoneyLine = { label: string; amount: number };

/** True for a bill that stores at least one Charge line. Whole-baht rounding alone is not one. */
export function hasLines(bill: { chargeLines?: unknown }): boolean {
  return Array.isArray(bill.chargeLines) && bill.chargeLines.length > 0;
}

/** True for a bill that stores Charge lines, whole-baht rounding, or both. */
export function hasCharges(bill: { chargeLines?: unknown; wholeBaht?: unknown }): boolean {
  return bill.wholeBaht === true || hasLines(bill);
}

/** One row per line, in the stored order. The amount is what the line adds to the Bill total: a discount is negative. */
export function chargeRows(lines: readonly ShownChargeLine[] | undefined): MoneyLine[] {
  return (lines ?? []).map(({ kind, name, value, unit, amount }) => {
    const lowers = kind === "food_discount" || kind === "fee_discount";
    // A discount of 0 stays 0: -0 would print as "-0.00".
    return { label: unit === "percent" ? `${name} ${value}%` : name, amount: lowers && amount !== 0 ? -amount : amount };
  });
}

const sumOf = (amounts: unknown[]) => addSatang(...amounts.map(moneyInSatang));

/** One person's Share as a screen reads it: `parts` is missing on a bill without charges. */
export type OwnShare = { amount?: number; parts?: Partial<StoredParts> | null };

/**
 * What a person's Share is made of: their items, their part of every line, and
 * the rounding if there is any. Empty unless the stored parts belong to these
 * lines and sum to the Share, so a screen then shows the Share alone.
 */
export function shareRows(lines: readonly ShownChargeLine[] | undefined, { amount, parts }: OwnShare): MoneyLine[] {
  const labels = chargeRows(lines).map((row) => row.label);
  if (!parts || !Array.isArray(parts.lines) || parts.lines.length !== labels.length) return [];
  const { items = NaN, lines: own, rounding = 0 } = parts;
  // A part that is not money makes the sum NaN, which equals nothing.
  if (sumOf([items, ...own, rounding]) !== moneyInSatang(amount)) return [];
  return [
    { label: "รายการ", amount: items },
    ...labels.map((label, index) => ({ label, amount: own[index] })),
    ...(rounding !== 0 ? [{ label: "ปัดเศษ", amount: rounding }] : []),
  ];
}

/** The fields of a bill that its receipt adds up. */
type ReceiptBill = { items?: ReadonlyArray<{ price: number }>; chargeLines?: readonly ShownChargeLine[]; totalPrice: number };

/** The Items total. Each price is rounded: an old bill can hold one with more than two decimals. */
const itemsInSatang = (bill: ReceiptBill) => addSatang(...(bill.items ?? []).map((item) => Math.round(item.price * 100)));

/**
 * The Charge lines a receipt lists between the items and the Bill total, with
 * the Items total. Null when the bill has none, or when they do not sum to its
 * total: a half-done draft whose discount is more than its items has a total of 0.
 */
export function receiptLines(bill: ReceiptBill): { itemsTotal: number; lines: readonly ShownChargeLine[] } | null {
  const lines = bill.chargeLines ?? [];
  const itemsSatang = itemsInSatang(bill);
  const adds = addSatang(itemsSatang, sumOf(chargeRows(lines).map((row) => row.amount))) === moneyInSatang(bill.totalPrice);
  return hasLines(bill) && adds ? { itemsTotal: fromSatang(itemsSatang), lines } : null;
}

/**
 * What the history's receipt prints between the items and the Bill total: every
 * Charge line, or one line for the whole difference on a bill without lines.
 */
export function rowsBeforeTotal(bill: ReceiptBill): MoneyLine[] {
  const charges = receiptLines(bill);
  if (charges) return chargeRows(charges.lines);
  if (!bill.items?.length) return [];
  const extra = Math.round((bill.totalPrice - fromSatang(itemsInSatang(bill))) * 100) / 100;
  return extra === 0 ? [] : [{ label: extra > 0 ? "ค่าบริการ / ภาษี" : "ส่วนลด", amount: extra }];
}
