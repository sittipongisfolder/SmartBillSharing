// The bill total of a bill without Charge lines: it follows the sum of the items
// until a different total is typed, and then it stays. With lines the total comes
// from lib/charges (charges.ts).
import { addSatang, capSatang, fromSatang, multiplySatang, parseMoney, subtractSatang, toSatang } from "@/lib/money";
import { MAX_AMOUNT, type ItemRow } from "./types";

const MAX_SATANG = toSatang(MAX_AMOUNT);

/** Quantity from the text of its field: at least 1. */
export function quantity(text: string): number {
  const n = parseInt(text || "1", 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** Unit price from the text of its field, in satang; what is not (yet) a number is 0. */
function unitSatang(text: string): number {
  return toSatang(parseMoney(text));
}

/** Unit price from the text of its field, in baht. */
export function unitPrice(text: string): number {
  return fromSatang(unitSatang(text));
}

function lineSatang(row: ItemRow): number {
  return capSatang(multiplySatang(unitSatang(row.price), quantity(row.qty)), MAX_SATANG);
}

/** Quantity times unit price, in baht. */
export function lineTotal(row: ItemRow): number {
  return fromSatang(lineSatang(row));
}

function sumSatang(items: ItemRow[]): number {
  const named = items.filter((row) => row.name.trim());
  return capSatang(addSatang(...named.map(lineSatang)), MAX_SATANG);
}

/** What the saved items add up to: rows with no name are not saved. */
export function itemsSum(items: ItemRow[]): number {
  return fromSatang(sumSatang(items));
}

export type TotalResult = {
  itemsSum: number;
  total: number;
  /** True when the person typed a total that differs from the items. */
  typed: boolean;
  /** total - itemsSum: a service charge is positive, a discount negative. */
  difference: number;
};

/** The bill total for the items and what the person typed (null = nothing). */
export function resolveTotal(items: ItemRow[], typedTotal: number | null): TotalResult {
  const sum = sumSatang(items);
  const typedSatang = typedTotal !== null && typedTotal > 0 ? toSatang(typedTotal) : null;
  // A total equal to the items sum is the items talking: it follows them.
  const typed = typedSatang !== null && typedSatang !== sum;
  const total = typed ? capSatang(typedSatang, MAX_SATANG) : sum;
  return { itemsSum: fromSatang(sum), total: fromSatang(total), typed, difference: fromSatang(subtractSatang(total, sum)) };
}

/**
 * What the form keeps when a total is typed: null (follow the items) for an
 * empty or zero total or one equal to the computed total (the items sum on a
 * bill without Charge lines), else the typed amount.
 */
export function typeTotal(value: number, items: ItemRow[], computed: number = itemsSum(items)): number | null {
  if (!(value > 0)) return null;
  return toSatang(value) === toSatang(computed) ? null : value;
}
