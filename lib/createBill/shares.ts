// Who pays how much, for the three ways of splitting. Every money rule, the
// percent figures included, comes from lib/money.ts.
import {
  absSatang,
  addSatang,
  allocateByWeights,
  clampPercent,
  fromSatang,
  parseMoney,
  percentOfSatang,
  splitByItems,
  splitEqually,
  subtractSatang,
  toSatang,
} from "@/lib/money";
import { isSelectableParticipant } from "./draftRows";
import { lineTotal, resolveTotal, type TotalResult } from "./total";
import type { BillInput, ItemRow, Participant, PercentEntry } from "./types";

export type ShareRow = {
  participant: Participant;
  amount: number;
  /** Percentage split only: the row's share of the total, to two decimals. */
  percent?: number;
};

export type Computed = {
  total: TotalResult;
  /** One row per person on the bill, in the order of the people list. */
  rows: ShareRow[];
  /** By item: the named items nobody (still on the bill) was picked for. They are the owner's. */
  unassigned: { count: number; amount: number };
  /** Percentage split: what is still to share (positive) or over (negative), after the rounding allowance. */
  percentGap: number;
  /** Percentage split: some person has no percent or amount while others do. */
  percentMissing: boolean;
};

type PercentRowInput = { key: string } & PercentEntry;

/** True when the person typed something above zero in the field of the row's own mode. */
export function hasValue(entry: PercentEntry | undefined): boolean {
  if (!entry) return false;
  // Only the field of the row's own mode counts: the other one may be stale.
  return entry.mode === "amount"
    ? typeof entry.amount === "number" && entry.amount > 0
    : typeof entry.percent === "number" && entry.percent > 0;
}

function isMissing(entry: PercentEntry | undefined): boolean {
  if (!entry) return true;
  if (entry.mode === "amount") return !(typeof entry.amount === "number" && entry.amount > 0);
  return !(typeof entry.percent === "number" && Number.isFinite(entry.percent));
}

/**
 * Percent rows against a total. A row typed as a percent takes that part of the
 * total, a row typed in baht keeps its amount. With nobody typing anything the
 * split is equal. A gap of up to one satang per percent row (what rounding the
 * percentages leaves) goes onto the last percent row; a bigger one is returned
 * as `gap` for the person to fix, and no one else's share is changed.
 */
export function percentShares(
  total: number,
  entries: PercentRowInput[],
): { rows: Array<{ key: string; amount: number; percent: number }>; gap: number; missing: boolean } {
  const totalSatang = toSatang(total);
  if (entries.length === 0) return { rows: [], gap: 0, missing: false };

  if (!entries.some((entry) => hasValue(entry))) {
    const equal = splitEqually(total, entries.length);
    return {
      rows: entries.map((entry, index) => ({
        key: entry.key,
        amount: equal[index],
        percent: percentOfSatang(toSatang(equal[index]), totalSatang),
      })),
      gap: 0,
      missing: false,
    };
  }

  const missing = entries.some((entry) => isMissing(entry));
  const satang = entries.map((entry) => {
    if (isMissing(entry)) return 0;
    if (entry.mode === "amount") return toSatang(Number(entry.amount));
    const percent = clampPercent(parseMoney(entry.percent));
    return toSatang(allocateByWeights(total, [percent, 100 - percent])[0]);
  });

  let gap = subtractSatang(totalSatang, addSatang(...satang));
  const percentRows = entries.filter((entry) => entry.mode !== "amount").length;
  if (!missing && gap !== 0 && absSatang(gap) <= percentRows) {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].mode === "amount" || addSatang(satang[i], gap) < 0) continue;
      satang[i] = addSatang(satang[i], gap);
      gap = 0;
      break;
    }
  }

  return {
    rows: entries.map((entry, index) => ({
      key: entry.key,
      amount: fromSatang(satang[index]),
      percent: percentOfSatang(satang[index], totalSatang),
    })),
    gap: fromSatang(gap),
    missing,
  };
}

/** The people an item is really on: its picks that are still on the bill, once each. */
export function pickedIds(row: ItemRow, keys: string[]): string[] {
  const known = new Set(keys);
  return Array.from(new Set(row.assignedTo)).filter((key) => known.has(key));
}

function namedItems(items: ItemRow[]): ItemRow[] {
  return items.filter((row) => row.name.trim());
}

/**
 * By-item shares. An item nobody on the bill was picked for is handed to the
 * owner before the split, so it carries its part of a service charge like every
 * other item (spec #15 reference case: 184.25 for the owner with the 60.00 dish).
 */
function itemShares(args: {
  total: number;
  items: ItemRow[];
  keys: string[];
  ownerKey: string;
}): { shares: Record<string, number>; unassigned: { count: number; amount: number } } {
  let count = 0;
  let amountSatang = 0;
  const inputs = namedItems(args.items).map((row) => {
    const picked = pickedIds(row, args.keys);
    if (picked.length === 0) {
      count += 1;
      amountSatang = addSatang(amountSatang, toSatang(lineTotal(row)));
    }
    return { price: lineTotal(row), assignedKeys: picked.length > 0 ? picked : [args.ownerKey] };
  });

  const { shares } = splitByItems({
    total: args.total,
    items: inputs,
    participantKeys: args.keys,
    ownerKey: args.ownerKey,
  });
  return { shares, unassigned: { count, amount: fromSatang(amountSatang) } };
}

/** Everything the screen and the payload need from the form's state. */
export function computeBill(input: BillInput): Computed {
  const people = input.participants.filter(isSelectableParticipant);
  const total = resolveTotal(input.items, input.typedTotal);
  const noUnassigned = { count: 0, amount: 0 };

  if (people.length === 0) {
    return { total, rows: [], unassigned: noUnassigned, percentGap: 0, percentMissing: false };
  }

  if (input.splitType === "percentage") {
    const result = percentShares(
      total.total,
      people.map((p) => ({
        key: p.localId,
        ...(input.percent[p.localId] ?? { mode: "percent" as const, percent: "" as const, amount: "" as const }),
      })),
    );
    return {
      total,
      rows: people.map((participant, index) => ({
        participant,
        amount: result.rows[index].amount,
        percent: result.rows[index].percent,
      })),
      unassigned: noUnassigned,
      percentGap: result.gap,
      percentMissing: result.missing,
    };
  }

  if (input.splitType === "personal") {
    const keys = people.map((p) => p.localId);
    const ownerKey = input.ownerKey && keys.includes(input.ownerKey) ? input.ownerKey : keys[0];
    const { shares, unassigned } = itemShares({ total: total.total, items: input.items, keys, ownerKey });
    return {
      total,
      rows: people.map((participant) => ({ participant, amount: shares[participant.localId] ?? 0 })),
      unassigned,
      percentGap: 0,
      percentMissing: false,
    };
  }

  const equal = splitEqually(total.total, people.length);
  return {
    total,
    rows: people.map((participant, index) => ({ participant, amount: equal[index] })),
    unassigned: noUnassigned,
    percentGap: 0,
    percentMissing: false,
  };
}
