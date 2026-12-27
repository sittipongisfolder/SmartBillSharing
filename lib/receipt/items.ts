// Items from the text model or a parser, checked and in one shape. Pure.
import { cleanSpaces, isRecord, round2, toNumber, type ReceiptItem } from "./amounts";
import { isBadItemName } from "./labels";

export function normalizeStructuredItems(itemsUnknown: unknown): ReceiptItem[] {
  if (!Array.isArray(itemsUnknown)) return [];

  return itemsUnknown
    .map((it: unknown) => {
      // The text model's compact row: [name, qty, the row's printed amount].
      const obj: Record<string, unknown> = Array.isArray(it)
        ? { name: it[0], qty: it[1], line_total: it[2] }
        : isRecord(it) ? it : {};

      const name = cleanSpaces(String(obj.name ?? "").trim());
      const qty = Math.max(1, Math.floor(toNumber(obj.qty, 1)));

      // A missing value stays unknown: toNumber reads undefined as "", which is 0.
      const numberOrNaN = (v: unknown) =>
        v == null || v === "" ? Number.NaN : toNumber(v, Number.NaN);
      const unitPrice = numberOrNaN(obj.unit_price ?? obj.price ?? obj.unitPrice);
      const lineTotal = numberOrNaN(obj.line_total ?? obj.lineTotal ?? obj.total);

      const safeUnitPrice =
        Number.isFinite(unitPrice) && unitPrice >= 0
          ? round2(unitPrice)
          : Number.isFinite(lineTotal) && lineTotal >= 0 && qty > 0
            ? round2(lineTotal / qty)
            : Number.NaN;

      const safeLineTotal =
        Number.isFinite(lineTotal) && lineTotal >= 0
          ? round2(lineTotal)
          : Number.isFinite(safeUnitPrice)
            ? round2(safeUnitPrice * qty)
            : Number.NaN;

      if (
        !name ||
        isBadItemName(name) ||
        !Number.isFinite(safeUnitPrice) ||
        safeUnitPrice < 0 ||
        !Number.isFinite(safeLineTotal) ||
        safeLineTotal < 0
      ) {
        return null;
      }

      return {
        name,
        qty,
        unit_price: safeUnitPrice,
        line_total: safeLineTotal,
      };
    })
    .filter((it): it is ReceiptItem => it !== null);
}

export function normalizeSimpleItems(
  items: Array<{ name: string; qty: number; price: number; lineTotal?: number }>,
): ReceiptItem[] {
  return items
    .map((it) => {
      const name = cleanSpaces(it.name);
      const qty = Math.max(1, Math.floor(it.qty));
      const unitPrice = round2(toNumber(it.price, Number.NaN));

      if (
        !name ||
        isBadItemName(name) ||
        !Number.isFinite(unitPrice) ||
        unitPrice < 0
      ) {
        return null;
      }

      return {
        name,
        qty,
        unit_price: unitPrice,
        line_total: it.lineTotal ?? round2(unitPrice * qty),
      };
    })
    .filter((it): it is ReceiptItem => it !== null);
}
