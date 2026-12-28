// From a receipt's OCR text to a bill: the items, the charges under them and the
// total. The table is read here first; when it adds up to the printed total the
// text model is not asked, which is most of a scan's waiting time.
import { keepLineTotal, type OcrItem } from "@/lib/ocrItems";
import { readAppScreen } from "./appScreen";
import { SUMMARY_MONEY, round2, sumLineTotals, toNumber, type ReceiptItem } from "./amounts";
import { normalizeSimpleItems } from "./items";
import { isBadItemName } from "./labels";
import { parseItemsFromText } from "./lines";
import { proveRead, proveSummary, type ProvenRead, type ReceiptCharge } from "./reconcile";
import { findTotalFromText, splitAtSummary } from "./summary";
import { readOcrTable } from "./table";
import { sanitizeTitle } from "./title";

export type ModelRead = { title: string | null; items: ReceiptItem[]; total: number | null };

export type ReceiptRead = {
  title: string | null;
  items: OcrItem[];
  charges: ReceiptCharge[];
  total: number | null;
  /** The total was read from the receipt; false = it is the items' own sum. */
  total_printed: boolean;
  /** The printed total of the food, when only the dishes do not fit what is printed; else null. */
  items_total: number | null;
  raw_text: string | null;
};

export type ReadSource = "table" | "lines" | "model" | "pattern";
export type ReadResult = { read: ReceiptRead; source: ReadSource; proven: boolean };

/**
 * Whether the numbers read as quantities can be: a receipt may number its rows
 * (1, 2, 3) or start them with a code (101), and the total cannot show it, as
 * the amounts are the same. When in doubt the text model is asked.
 */
function looksCounted(items: ReceiptItem[]): boolean {
  const climbs = items.length > 1 && items.every((item, i) => i === 0 || item.qty > items[i - 1].qty);
  return !climbs && items.every((item) => item.qty <= 20 && Math.round(item.line_total * 100) % item.qty === 0);
}

/** Without a table: every priced line starts with a number, or none does. A mix hides row numbers and unknown charges. */
function isOneLayout(dishes: string): boolean {
  const priced = dishes.split(/\r?\n/).filter((line) => /\d\.\d{2}\s*$/.test(line));
  const numbered = priced.filter((line) => /^\s*\d{1,3}\s/.test(line)).length;
  return numbered === 0 || numbered === priced.length;
}

/**
 * `askModel` asks the text model for the title, the items and the total; it
 * answers no items when it fails or has no time left. Null = nothing was read.
 */
export async function readReceipt(rawText: string, markup: string, askModel: () => Promise<ModelRead>): Promise<ReadResult | null> {
  // An OCR answer with a table gives its items from the table's rows only (owner, 2026-12-07).
  // A word list ("**OCR Detected Words:** a, b") has no lines to read.
  const table = readOcrTable(markup);
  const isWordList = /(?:^|\n)[#*\s]*(?:OCR\s+)?Detected Words[*\s]*:/i.test(markup);
  // Rows are separate rows on the receipt: two "1 Water 15.00" rows are two orders.
  const ownItems = normalizeSimpleItems(table.hasTable ? table.items : isWordList ? [] : parseItemsFromText(rawText));
  const parts = splitAtSummary(rawText);
  const summary = table.hasTable ? table.underItems : parts.summary;
  const rows = table.hasTable || isWordList ? ownItems : normalizeSimpleItems(parseItemsFromText(parts.dishes));

  const answer = (title: string | null, proven: ProvenRead, source: ReadSource, itemsTotal: number | null = null): ReadResult => ({
    read: {
      title: sanitizeTitle(title, rawText),
      items: proven.items.map(keepLineTotal),
      charges: proven.charges,
      total: proven.total,
      total_printed: true,
      items_total: itemsTotal,
      raw_text: rawText || null,
    },
    source,
    proven: true,
  });

  // It may be a delivery app's order screen. On one that was paid in part with
  // something else, a sum that fits proves the wrong total.
  const app = readAppScreen(rawText);
  const canProve = !app?.partPaid;

  const nameFirst = normalizeSimpleItems(table.nameFirst);
  const quick =
    (table.quantitiesAreSure && looksCounted(rows) && (table.hasTable || isOneLayout(parts.dishes)) ? proveRead(rows, table.voids, summary) : null) ??
    (table.items.length === 0 && looksCounted(nameFirst) ? proveRead(nameFirst, table.voids, table.underNameFirst) : null);
  if (quick && canProve) return answer(null, quick, table.hasTable ? "table" : "lines");

  // The shop's reader goes first; what it cannot prove may be the app's.
  const fromApp = app?.counted && canProve ? proveRead(app.items, [], app.summary) : null;
  if (fromApp) return answer(null, fromApp, "lines");

  // The model gives one row per receipt row; two equal rows are two orders.
  const model = await askModel();
  const underModel = nameFirst.length > 0 && table.items.length === 0 ? table.underNameFirst : summary;
  const proven =
    // The model may have taken a cancelled row off already.
    proveRead(model.items, table.voids, underModel, model.total) ??
    (table.voids.length > 0 ? proveRead(model.items, [], underModel, model.total) : null) ??
    (app ? proveRead(model.items, [], app.summary, model.total) : null);
  if (proven && canProve) return answer(model.title, proven, "model");

  // Nothing adds up: the read that looks right, as it was read, and the person checks it.
  const appOnly = app !== null && app.items.length > ownItems.length ? app : null;
  const own = appOnly?.items ?? ownItems;
  const ownTotal = findTotalFromText(appOnly?.summary ?? (table.hasTable ? table.summaryText : rawText));
  const expected = model.total ?? ownTotal ?? (own.length > 0 ? sumLineTotals(own) : null);
  const looksRight =
    model.items.length > 0 &&
    !model.items.some((item) => isBadItemName(item.name)) &&
    (expected === null || Math.abs(sumLineTotals(model.items) - expected) <= Math.max(5, expected * 0.2));
  const items = looksRight ? model.items : own;
  if (items.length === 0) return null;

  // The lines under the dishes add up among themselves: only a dish was lost or misread.
  // The model may have taken a cancelled row off already, so then the table's own rows are used.
  const useOwn = table.voids.length > 0;
  const under = proveSummary(useOwn ? own : items, table.voids, appOnly?.summary ?? underModel);
  if (under && canProve) return { ...answer(model.title, under, looksRight && !useOwn ? "model" : "pattern", under.itemsTotal), proven: false };

  // The model's total goes with the model's rows; without them it counts only when no
  // total line was read here and the receipt does print that amount.
  const isPrinted = model.total !== null && [...(appOnly?.summary ?? rawText).matchAll(SUMMARY_MONEY)].some((m) => toNumber(m[1]) === model.total);
  const printed = (looksRight ? model.total : null) ?? ownTotal ?? (isPrinted ? model.total : null);
  const total = round2(printed ?? sumLineTotals(items));
  return {
    read: {
      title: sanitizeTitle(model.title, rawText),
      items: items.map(keepLineTotal),
      charges: [],
      total: total > 0 ? total : null,
      total_printed: printed !== null,
      items_total: null,
      raw_text: rawText || null,
    },
    source: looksRight ? "model" : "pattern",
    proven: false,
  };
}
