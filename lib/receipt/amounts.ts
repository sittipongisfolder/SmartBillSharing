// Numbers and text as a receipt prints them. Pure.

export type ReceiptItem = {
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
};

// An amount as a receipt prints it: "1,234.00", "1234.00", "120" or "80.5".
// Plain digits longer than three need decimals, so an order or phone number is
// not read as money.
export const MONEY = String.raw`(?:\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d{4,}\.\d{1,2})`;
// An amount with exactly two decimals, as a receipt prints a price or a total.
export const MONEY_2DP = String.raw`(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2}`;
// The sign is read so a negative summary amount ("Total Vat Included -0.06") is
// skipped rather than taken as the total. Used with matchAll only (it is global).
export const SUMMARY_MONEY = new RegExp(`(-?${MONEY_2DP})`, "g");
// The amount in a table cell: the column says it is money, so plain digits of
// any length count, and a currency mark or a trailing ".-" is left out.
export const AMOUNT_CELL = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function toNumber(v: unknown, fallback = 0) {
  const n =
    typeof v === "number"
      ? v
      : Number(
          String(v ?? "")
            .replace(/,/g, "")
            .replace(/[^\d.-]/g, ""),
        );
  return Number.isFinite(n) ? n : fallback;
}

export function round2(n: number) {
  return Math.round(n * 100) / 100;
}

export function cleanSpaces(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function compactForCompare(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9\u0E00-\u0E7F]/g, "");
}

export function positiveNumberOrNull(v: unknown) {
  const n = toNumber(v, Number.NaN);
  return Number.isFinite(n) && n > 0 ? round2(n) : null;
}

// A table cell's amount without its currency mark or a trailing ".-":
// "฿120", "120฿", "95.00 THB", "80 บาท" and "95.-" all read as the number.
export function amountFromCell(text: string) {
  const bare = text
    .replace(/^(?:฿|THB)\s*/i, "")
    .replace(/\s*(?:฿|บาท|baht|THB)$/i, "")
    .replace(/\.-$/, "");
  return AMOUNT_CELL.test(bare) ? bare : null;
}

export function sumLineTotals(items: ReceiptItem[]) {
  return round2(items.reduce((sum, item) => sum + item.line_total, 0));
}
