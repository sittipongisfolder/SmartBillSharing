// What "ใช้ข้อมูลนี้" puts on the form: the title, the items, nothing else.
// The raw OCR text only ever feeds the line parser below; it is never kept as
// the bill's description (it is noise, and the equal page never did).
import { parseFallbackItems } from "./ocrFallback";
import { newItem } from "./formState";
import type { ItemRow } from "./types";

export type AcceptedRead = {
  title: string | null;
  rawText: string;
  /** The ticked, named rows of the review. */
  rows: ItemRow[];
};

export type FormPatch = { title: string | null; items: ItemRow[] };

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
  return { title: accepted.title?.trim() || null, items: items.length > 0 ? items : [newItem(newId())] };
}
