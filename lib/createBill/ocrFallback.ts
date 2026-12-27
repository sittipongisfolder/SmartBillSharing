// The raw-text line parser: what the three old create pages ran over the
// receipt's raw OCR text when nothing was ticked in the review. Moved here
// unchanged in what it returns (issue #52), with one guard added.
import { parseMoney } from "@/lib/money";

export type FallbackItem = { name: string; qty: number; price: number };

/**
 * A receipt line is short. The pattern below backtracks over a run of spaces
 * (the cost grows with the square of the run), so a pasted line of tens of
 * thousands of spaces would freeze the tab; a line longer than this is not an
 * item line and is passed over.
 */
const MAX_LINE = 300;

const SKIP_WORDS = [
  "total", "subtotal", "vat", "tax", "receipt", "date", "time", "cashier", "thank you",
  "ยอดรวม", "รวมทั้งสิ้น", "ใบเสร็จ", "วันที่", "เวลา", "ภาษี", "สุทธิ", "ค่าบริการ",
  "service", "charge", "items", "qty",
];

const ITEM_LINE = /^(?:\d+\.\s+)?(.+?)\s{2,}(\d+)\s+(\d{1,3}(?:,\d{3})*\.?\d{0,2})\s*(?:บาท|฿)?$/i;

/** The items a table of receipt lines holds: "name  qty  price", two or more spaces between. */
export function parseFallbackItems(rawText: string): FallbackItem[] {
  const items: FallbackItem[] = [];
  for (const line of rawText.split(/\r?\n/)) {
    if (line.length > MAX_LINE) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^[-–]\s/.test(trimmed)) continue;
    const lower = trimmed.toLowerCase();
    if (SKIP_WORDS.some((word) => lower.includes(word))) continue;

    const match = trimmed.match(ITEM_LINE);
    if (!match) continue;

    const [, nameRaw, qtyRaw, priceRaw] = match;
    const name = nameRaw.trim().replace(/^[0-9.\-*)\s]+/, "").trim();
    if (name.length < 2) continue;

    const qty = parseInt(qtyRaw, 10);
    const price = parseMoney(priceRaw);
    if (qty <= 0 || !(price > 0)) continue;

    items.push({ name: name.slice(0, 100), qty, price });
  }
  return items;
}
