// The OCR review sheet's rows: what the person ticks and edits before a read
// is used. Pure; the sheet only draws it.
import { parseMoney } from "@/lib/money";
import type { OcrItem } from "@/lib/ocrItems";
import { itemsSum } from "./total";
import type { ItemRow } from "./types";

/** What the receipt reader answered, as the form uses it. */
export type OcrRead = {
  title: string | null;
  items: OcrItem[];
  total: number | null;
  rawText: string;
};

export type ReviewRow = { row: ItemRow; checked: boolean };

/** Lines that are not things somebody ate: they start unticked (today's list). */
const NOT_AN_ITEM = [
  "total", "subtotal", "vat", "tax", "service", "charge", "discount", "receipt", "date", "time", "thank you",
  "ยอดรวม", "รวมทั้งสิ้น", "ใบเสร็จ", "วันที่", "เวลา", "ภาษี", "สุทธิ", "ค่าบริการ",
];

export function tickedByDefault(name: string): boolean {
  const lower = String(name ?? "").trim().toLowerCase();
  if (!lower) return false;
  return !NOT_AN_ITEM.some((word) => lower.includes(word));
}

/** A whole number of at least 1, as text, from what the reader gave. */
function qtyText(qty: unknown): string {
  const n = Number(qty);
  return Number.isFinite(n) && n >= 1 ? String(parseInt(String(n), 10)) : "1";
}

/** The unit price to whole satang, as the text of a price field. */
function priceText(price: unknown): string {
  const n = parseMoney(price);
  return n > 0 ? String(n) : "0";
}

export function reviewRows(items: OcrItem[], newId: () => string): ReviewRow[] {
  return items.map((item) => ({
    row: { id: newId(), name: String(item.name ?? ""), qty: qtyText(item.qty), price: priceText(item.unit_price), assignedTo: [] },
    checked: tickedByDefault(item.name),
  }));
}

export type ReviewTotals = {
  /** The receipt's printed total, or the rows' sum when it printed none. */
  fromOcr: number;
  /** Every row. */
  all: number;
  /** The ticked rows: what the form gets. */
  selected: number;
  count: number;
};

export function reviewTotals(rows: ReviewRow[], ocrTotal: number | null): ReviewTotals {
  const all = itemsSum(rows.map((r) => r.row));
  const ticked = rows.filter((r) => r.checked);
  return {
    fromOcr: ocrTotal !== null && ocrTotal > 0 ? ocrTotal : all,
    all,
    selected: itemsSum(ticked.map((r) => r.row)),
    count: ticked.length,
  };
}

/** The rows the person ticked that still have a name. */
export function tickedRows(rows: ReviewRow[]): ItemRow[] {
  return rows.filter((r) => r.checked && r.row.name.trim()).map((r) => ({ ...r.row, name: r.row.name.trim() }));
}
