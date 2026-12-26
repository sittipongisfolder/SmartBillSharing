// The Charge lines of a stored bill as the screens list them (spec #86). Safe in
// the browser: lib/billCharges.ts, which settles the money, reads the database.

import type { StoredChargeLine } from "@/lib/billCharges";

/** The fields of a stored line that a screen reads. */
export type ShownChargeLine = Pick<StoredChargeLine, "kind" | "name" | "value" | "unit" | "amount">;

/** True for a bill that stores Charge lines, whole-baht rounding, or both. */
export function hasCharges(bill: { chargeLines?: unknown; wholeBaht?: unknown }): boolean {
  return bill.wholeBaht === true || (Array.isArray(bill.chargeLines) && bill.chargeLines.length > 0);
}

/** One row per line, in the stored order. The amount is what the line adds to the Bill total: a discount is negative. */
export function chargeRows(lines: readonly ShownChargeLine[] | undefined): Array<{ label: string; amount: number }> {
  return (lines ?? []).map(({ kind, name, value, unit, amount }) => {
    const lowers = kind === "food_discount" || kind === "fee_discount";
    // A discount of 0 stays 0: -0 would print as "-0.00".
    return { label: unit === "percent" ? `${name} ${value}%` : name, amount: lowers && amount !== 0 ? -amount : amount };
  });
}
