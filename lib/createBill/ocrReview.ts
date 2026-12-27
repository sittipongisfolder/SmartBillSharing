// The OCR review sheet's rows: what the person ticks and edits before a read
// is used. Pure; the sheet only draws it.
import { calculateCharges } from "@/lib/charges";
import { absSatang, fromSatang, parseMoney, subtractSatang, toSatang } from "@/lib/money";
import type { OcrItem } from "@/lib/ocrItems";
import { isReceiptLabel } from "@/lib/receipt/labels";
import { linesAfterRead, type NewCharge } from "./charges";
import { itemsSum, lineTotal } from "./total";
import type { ItemRow } from "./types";

/** A charge read from the receipt; `printedPercent` is only shown ("10%" beside an amount that is not quite 10%). */
export type ReadCharge = NewCharge & { printedPercent?: number };

/** What the receipt reader answered, as the form uses it. */
export type OcrRead = {
  title: string | null;
  items: OcrItem[];
  /** The service charge, VAT, discounts and fees that make the items add up to the total. */
  charges: ReadCharge[];
  /** The total printed on the receipt; null when none was read. */
  printedTotal: number | null;
  /** The food's printed total, when a dish was lost or misread but the charges were read right. */
  printedItemsTotal: number | null;
  rawText: string;
};

export type ReviewRow = { row: ItemRow; checked: boolean };

/** Lines that are not things somebody ate start unticked. */
export function tickedByDefault(name: string): boolean {
  const text = String(name ?? "").trim();
  return text !== "" && !isReceiptLabel(text);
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

/** A charge as the sheet lists it: under its own name, with the percent the receipt prints. */
export function chargeLabel(charge: ReadCharge): string {
  const percent = charge.unit === "percent" ? charge.value : charge.printedPercent;
  return percent === undefined ? charge.name : `${charge.name} ${percent}%`;
}

/** The read with only the charges the person left ticked, as Charge lines of the form. */
export function withCharges(read: OcrRead, ticked: boolean[]): OcrRead {
  const charges = read.charges.filter((_, i) => ticked[i]).map(({ kind, name, value, unit }) => ({ kind, name, value, unit }));
  return { ...read, charges };
}

/** What the bill's total follows: the receipt's printed total, or the ticked rows and the charges. */
export type TotalSource = "receipt" | "items";

/** Whether the person took a dish off that was read as one. */
export function tookDishOff(rows: ReviewRow[]): boolean {
  return rows.some((r) => !r.checked && tickedByDefault(r.row.name));
}

/**
 * The printed total, until the person takes a charge off, or a dish that was read as one:
 * then the bill is no longer the whole receipt.
 */
export function totalSource(rows: ReviewRow[], read: OcrRead, tookChargeOff = false): TotalSource {
  return read.printedTotal === null || tookDishOff(rows) || tookChargeOff ? "items" : "receipt";
}

export type ReviewBill = {
  /** How many rows are ticked. */
  count: number;
  itemsTotal: number;
  /** The receipt's charges as the bill will hold them, and the difference to the total used. */
  lines: Array<{ name: string; amount: number }>;
  total: number;
  /** What the printed total has beyond the ticked rows and the charges; 0 = they agree (a shop's rounding is no difference). */
  missing: number;
  /** The part of it that is food, when the receipt tells: positive = a dish is missing. */
  missingFood: number | null;
};

/** The name of a row that stands for a dish the reader lost. */
export const UNREAD_DISH = "รายการที่อ่านไม่ได้";

/** The rows with one more for the food that is missing; the person names it on the form. */
export function withUnreadDish(rows: ReviewRow[], amount: number, newId: () => string): ReviewRow[] {
  return [...rows, { row: { id: newId(), name: UNREAD_DISH, qty: "1", price: String(amount), assignedTo: [] }, checked: true }];
}

/** The bill the read makes: the same sums the form shows once it is accepted. `formLines`: the Charge lines the form has now. */
export function reviewBill(rows: ReviewRow[], read: OcrRead, source: TotalSource, formLines: NewCharge[] = []): ReviewBill {
  const ticked = tickedRows(rows);
  const total = source === "receipt" ? read.printedTotal : null;
  const lines = linesAfterRead(read.charges, total, formLines).filter((line) => line.value !== "");
  const amounts = (typedTotal: number | null) =>
    calculateCharges({
      splitType: "equal",
      items: ticked.map((row) => ({ price: lineTotal(row), assignedTo: [] })),
      lines: lines.map(({ kind, name, value, unit }) => ({ kind, name, value, unit })),
      typedTotal,
      participants: [{ key: "all" }],
      ownerKey: "all",
      wholeBaht: false,
    });
  const itemsTotal = itemsSum(ticked);
  const computed = amounts(null).billTotal ?? itemsTotal;
  const used = amounts(total);
  const difference = read.printedTotal === null ? 0 : subtractSatang(toSatang(read.printedTotal), toSatang(computed));
  return {
    count: ticked.length,
    itemsTotal,
    lines: (used.lines ?? []).map((line) => ({ name: line.name, amount: line.signedAmount })),
    total: used.billTotal ?? itemsTotal,
    missingFood: read.printedItemsTotal === null ? null : fromSatang(subtractSatang(toSatang(read.printedItemsTotal), toSatang(itemsTotal))),
    missing: absSatang(difference) < toSatang(1) ? 0 : fromSatang(difference),
  };
}

/** The rows the person ticked that still have a name. */
export function tickedRows(rows: ReviewRow[]): ItemRow[] {
  return rows.filter((r) => r.checked && r.row.name.trim()).map((r) => ({ ...r.row, name: r.row.name.trim() }));
}
