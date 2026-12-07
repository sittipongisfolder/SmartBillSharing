// The one line under an item on the by-item split: who it is on, or the warning
// that nobody was picked and it will count as the owner's (spec #15, frame B13).
import { formatAmount, splitEqually } from "@/lib/money";
import { pickedIds } from "./shares";
import { lineTotal } from "./total";
import type { ItemRow, Participant } from "./types";

export type ItemStatus = { tone: "ok" | "wait"; text: string };

/** A row with no name is not saved and not counted in the warning, so it gets no status (null). */
export function itemStatus(row: ItemRow, people: Participant[], ownerKey: string): ItemStatus | null {
  if (!row.name.trim()) return null;
  const ids = pickedIds(row, people.map((p) => p.localId));
  const nameOf = (id: string) => people.find((p) => p.localId === id)?.name ?? "";
  if (ids.length === 0) return { tone: "wait", text: `ยังไม่ได้เลือกคน: นับเป็นของ ${nameOf(ownerKey)}`.trim() };
  if (ids.length === 1) return { tone: "ok", text: `ของ ${nameOf(ids[0])}` };
  const each = splitEqually(lineTotal(row), ids.length)[0];
  return { tone: "ok", text: `หารกัน ${ids.length} คน คนละ ${formatAmount(each)}` };
}
