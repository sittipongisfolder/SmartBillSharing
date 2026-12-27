// Item rows from the HTML table Typhoon OCR 1.5 answers with. Pure.
import { htmlToText } from "@/lib/htmlToText";
import { amountFromCell, cleanSpaces, round2, toNumber } from "./amounts";
import { isBadItemName } from "./labels";
import type { VoidRow } from "./reconcile";
import { normalizeRawTextForParsing } from "./text";

// Typhoon OCR 1.5 renders a receipt's item rows as an HTML table: quantity,
// name, then the row's printed amount (a unit-price column may sit between).
// Read from that table alone, the fallback cannot take a header or a summary
// line ("Rounding 1,250.04") for an item. A row that starts with a label rather
// than a quantity ("Grand Total | 506") is a summary row: it joins the text
// outside the table, where the total is looked for. A row that starts with a
// quantity but is no item (a void "-1" row, "1 x") is left out of both, so an
// item named with "รวม" is not taken for the total.
export function readOcrTable(markup: string) {
  const hasTable = /<table[\s>]/i.test(markup);
  const items: TableItem[] = [];
  const voids: VoidRow[] = [];
  const otherRows: string[] = [];
  const rows = (markup.match(/<tr[\s\S]*?<\/tr>/gi) ?? []).map((row) =>
    (row.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) ?? []).map((c) => cleanSpaces(htmlToText(c))),
  );
  for (const cells of rows) {
    const item = itemFromTableCells(cells);
    const gone = item ? null : voidFromCells(cells);
    if (item) items.push(item);
    else if (gone) voids.push(gone);
    else if (cells.length > 0 && !/^-?\d/.test(cells[0])) otherRows.push(summaryLineFromCells(cells));
  }
  const outside = htmlToText(markup.replace(/<table[\s\S]*?<\/table>/gi, "\n"));
  const summaryText = normalizeRawTextForParsing([outside, ...otherRows].join("\n"));
  // The receipt's header stands above the table and has no charge or total.
  const below = htmlToText(markup.split(/<\/table>/i).at(-1) ?? "");
  const underItems = normalizeRawTextForParsing([...otherRows, below].join("\n"));
  const nameFirst = nameFirstItems(rows);
  // In such a table a dish stands where a summary row's label does: only the labels go under the items.
  const labelRows = rows.filter((cells) => cells.length > 1 && isBadItemName(cells[0])).map(summaryLineFromCells);
  const underNameFirst = normalizeRawTextForParsing([...labelRows, below].join("\n"));
  return { hasTable, items, voids, summaryText, underItems, nameFirst, underNameFirst, quantitiesAreSure: quantitiesAreSure(rows) };
}

type TableItem = { name: string; qty: number; price: number; lineTotal: number };

/** "-1 | Thai Tea | -45.00": what a cancelled row takes back. */
function voidFromCells(cells: string[]): VoidRow | null {
  if (cells.length < 3 || !/^-?\d{1,3}(?:\.0+)?$/.test(cells[0])) return null;
  const last = cells[cells.length - 1].replace(/\s/g, "").replace(/^\((.*)\)$/, "-$1");
  const amount = /^(?:฿|THB)?-|^-/.test(last) ? amountFromCell(last.replace("-", "")) : null;
  return amount === null || !cells[1] ? null : { name: cells[1], amount: toNumber(amount, 0) };
}

/**
 * The items of a table that starts with the name: "name | amount", "name | qty |
 * amount", "name | qty | unit | amount" (or unit before qty). Empty when a row
 * does not say which number is the quantity.
 */
function nameFirstItems(rows: string[][]): TableItem[] {
  const items: TableItem[] = [];
  for (const cells of rows) {
    const amount = cells.length < 2 ? null : amountFromCell(cells[cells.length - 1]);
    if (amount === null || !/[A-Za-z\u0E00-\u0E7F]/.test(cells[0]) || isBadItemName(cells[0])) continue;
    const lineTotal = toNumber(amount, 0);
    const between = cells.slice(1, -1);
    const counts = between.filter((cell) => /^\d{1,3}$/.test(cell));
    const prices = between.flatMap((cell) => (/^\d{1,3}$/.test(cell) ? [] : [amountFromCell(cell)]));
    const qty = counts.length === 0 ? 1 : Number(counts[0]);
    const agrees = prices.every((price) => price !== null && round2(toNumber(price, 0) * qty) === lineTotal);
    if (between.length > 2 || counts.length > 1 || prices.length > 1 || !agrees || (between.length > 0 && counts.length === 0)) return [];
    items.push({ name: cells[0], qty: Math.max(1, qty), price: round2(lineTotal / Math.max(1, qty)), lineTotal });
  }
  return items;
}

/** Whether a row with a unit price agrees with its first column; a row of three cells has nothing to compare. */
function quantitiesAreSure(rows: string[][]): boolean {
  return rows
    .filter((cells) => itemFromTableCells(cells))
    .every((cells) => {
      if (cells.length === 3) return true;
      const unit = amountFromCell(cells[cells.length - 2]);
      const amount = amountFromCell(cells[cells.length - 1]);
      return unit !== null && cells.length === 4 && round2(toNumber(unit, 0) * Number(cells[0])) === toNumber(amount, 0);
    });
}

// A summary row as a line the total search reads: its amount gets two decimals,
// so "Grand Total | 506" reads like "Grand Total 506.00".
export function summaryLineFromCells(cells: string[]) {
  const amount = amountFromCell(cells[cells.length - 1]);
  const minus = cells[cells.length - 1].match(/^-\s*(\d.*)$/);
  const lowered = minus ? amountFromCell(minus[1]) : null;
  if (cells.length > 1 && lowered !== null) return [...cells.slice(0, -1), `-${toNumber(lowered, 0).toFixed(2)}`].join("  ");
  if (cells.length < 2 || amount == null) return cells.join("  ");
  return [...cells.slice(0, -1), toNumber(amount, 0).toFixed(2)].join("  ");
}

export function itemFromTableCells(cells: string[]) {
  if (cells.length < 3) return null;
  const qtyText = cells[0];
  const amountText = amountFromCell(cells[cells.length - 1]);
  if (!/^\d{1,3}(?:\.0+)?$/.test(qtyText)) return null;
  if (amountText == null) return null;
  const qty = Number(qtyText);
  const lineTotal = toNumber(amountText, -1);
  const name = cells[1];
  if (qty < 1 || lineTotal < 0 || !name || isBadItemName(name)) return null;
  return { name, qty, price: round2(lineTotal / qty), lineTotal: round2(lineTotal) };
}
