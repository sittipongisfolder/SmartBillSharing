// What "ใช้ข้อมูลนี้" puts on the form: the title, the items, the receipt's
// charges and its total.
// The raw OCR text only ever feeds the line parser below; it is never kept as
// the bill's description (it is noise, and the equal page never did).
import { parseFallbackItems } from "./ocrFallback";
import type { NewCharge } from "./charges";
import { newItem } from "./formState";
import type { ChargeRow, ItemRow } from "./types";

export type AcceptedRead = {
  title: string | null;
  rawText: string;
  /** The ticked, named rows of the review. */
  rows: ItemRow[];
  /** The receipt's service charge, VAT, discounts and fees. */
  charges?: NewCharge[];
  /** The Bill total to use; null or missing = follow the items and the charges. */
  total?: number | null;
  /** The receipt has charges, also when the person took them all off. */
  hadCharges?: boolean;
};

export type FormPatch = { title: string | null; items: ItemRow[]; lines: ChargeRow[]; total: number | null; hadCharges: boolean };

export function readToFormPatch(accepted: AcceptedRead, newId: () => string): FormPatch {
  let items = accepted.rows;
  if (items.length === 0 && accepted.rawText) {
    items = parseFallbackItems(accepted.rawText).map((it) => ({
      id: newId(),
      name: it.name,
      qty: String(it.qty),
      price: String(it.price),
      assignedTo: [],
    }));
  }
  return {
    title: accepted.title?.trim() || null,
    items: items.length > 0 ? items : [newItem(newId())],
    lines: (accepted.charges ?? []).map((charge) => ({ ...charge, id: newId() })),
    total: accepted.total ?? null,
    hadCharges: accepted.hadCharges ?? false,
  };
}
