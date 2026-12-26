// Who pays how much, for the three ways of splitting. Every money rule, the
// percent figures included, comes from lib/money.ts.
import type { ChargeLine } from "@/lib/charges";
import { addSatang, fromSatang, splitByItems, splitEqually, toSatang } from "@/lib/money";
import type { FormChargeProblem } from "./chargeProblem";
import { chargesOf } from "./charges";
import { isSelectableParticipant } from "./draftRows";
import { percentShares } from "./percentShares";
import { lineTotal, resolveTotal, type TotalResult } from "./total";
import type { BillInput, ItemRow, Participant } from "./types";

export type ShareRow = {
  participant: Participant;
  amount: number;
  /** Percentage split only: the row's share of the total, to two decimals. */
  percent?: number;
  /** What the Share is made of, one signed amount per entry of `Computed.lines`; missing while the split has a problem. */
  parts?: { items: number; lines: number[]; rounding?: number };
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
  /** The Charge lines with their amounts as the calculation gives them, the adjustment last. A card with no value yet has none. */
  lines: ChargeLine[];
  /** What each card adds to the Bill total, by its id: a discount is negative. */
  lineAmounts: Record<string, number>;
  /** Whether the bill has any line (an adjustment alone included) or whole-baht rounding, and is sent with lines and parts. Any other bill is sent as before Charge lines. */
  charged: boolean;
  /** Why the lines leave no bill that can be opened. */
  chargeProblem: FormChargeProblem | null;
};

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

type Split = Pick<Computed, "rows" | "unassigned" | "percentGap" | "percentMissing">;

/** The Bill total over the people, without looking at the lines: the Shares of a bill that has none. */
function splitTotal(input: BillInput, people: Participant[], total: TotalResult): Split {
  const noUnassigned = { count: 0, amount: 0 };

  if (people.length === 0) {
    return { rows: [], unassigned: noUnassigned, percentGap: 0, percentMissing: false };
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
      rows: people.map((participant) => ({ participant, amount: shares[participant.localId] ?? 0 })),
      unassigned,
      percentGap: 0,
      percentMissing: false,
    };
  }

  const equal = splitEqually(total.total, people.length);
  return {
    rows: people.map((participant, index) => ({ participant, amount: equal[index] })),
    unassigned: noUnassigned,
    percentGap: 0,
    percentMissing: false,
  };
}

/** Everything the screen and the payload need from the form's state. */
export function computeBill(input: BillInput): Computed {
  const people = input.participants.filter(isSelectableParticipant);
  const { result, charged, lines, lineAmounts, total: withLines, problem } = chargesOf(input, people);
  const total = charged && withLines ? withLines : resolveTotal(input.items, input.typedTotal);
  const split = splitTotal(input, people, total);
  const shown = { total, lines, lineAmounts, charged, chargeProblem: problem };

  if (!result.ok) {
    // A percent bill shows what each typed percent comes to; otherwise no Share can be told.
    const unknown = charged && input.splitType !== "percentage";
    return { ...shown, ...split, rows: unknown ? split.rows.map((row) => ({ ...row, amount: 0 })) : split.rows };
  }
  if (!charged) return { ...shown, ...split };
  const rows = split.rows.map((row, index): ShareRow => {
    const { items, lines: parts, rounding, share } = result.participants[index];
    return { ...row, amount: share, parts: { items, lines: parts, ...(rounding === undefined ? {} : { rounding }) } };
  });
  return { ...shown, ...split, rows };
}

/** The names of the people whose Share whole-baht rounding took to 0. The owner only takes what is left, so is never one. */
export function roundedToZero({ rows }: Pick<Computed, "rows">, ownerKey?: string): string[] {
  return rows
    .filter(({ participant, amount, parts }) => participant.localId !== ownerKey && amount === 0 && (parts?.rounding ?? 0) < 0)
    .map(({ participant }) => participant.name);
}
