"use client";

// By item: who had this item. Tap the people (none = the owner's, one = theirs,
// several = shared); "ทุกคน" and "ล้าง" pick all or nobody. Chips are 44 px high.
import type { Dispatch } from "react";
import { itemStatus } from "@/lib/createBill/itemStatus";
import type { FormAction } from "@/lib/createBill/formState";
import type { ItemRow, Participant } from "@/lib/createBill/types";

export function AssignChips({
  row,
  index,
  people,
  ownerKey,
  dispatch,
}: {
  row: ItemRow;
  index: number;
  people: Participant[];
  ownerKey: string;
  dispatch: Dispatch<FormAction>;
}) {
  const status = itemStatus(row, people, ownerKey);
  return (
    <div className="mt-3" role="group" aria-label={`ใครกินรายการที่ ${index + 1}`}>
      <p className="label">ใครกิน</p>
      <div className="flex flex-wrap gap-2">
        {people.map((p) => {
          const on = row.assignedTo.includes(p.localId);
          return (
            <button
              key={p.localId}
              type="button"
              aria-pressed={on}
              className={`min-h-11 max-w-full truncate rounded-full border-[1.5px] px-4 text-sm font-semibold ${
                on ? "border-ink bg-ink text-white" : "border-line bg-paper text-ink"
              }`}
              onClick={() => dispatch({ type: "toggleAssign", itemId: row.id, localId: p.localId })}
            >
              {p.name}
            </button>
          );
        })}
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3">
        {status ? (
          <p className={`text-sm ${status.tone === "wait" ? "font-semibold text-saffron-deep" : "text-ink-soft"}`} data-testid={`item-status-${index}`}>
            {status.text}
          </p>
        ) : (
          <span />
        )}
        <span className="flex gap-1">
          <button type="button" className="min-h-11 min-w-11 px-2 text-sm font-semibold text-saffron-deep underline" onClick={() => dispatch({ type: "assignAll", itemId: row.id })}>
            ทุกคน
          </button>
          <button type="button" className="min-h-11 min-w-11 px-2 text-sm font-semibold text-saffron-deep underline" onClick={() => dispatch({ type: "clearAssign", itemId: row.id })}>
            ล้าง
          </button>
        </span>
      </div>
    </div>
  );
}
