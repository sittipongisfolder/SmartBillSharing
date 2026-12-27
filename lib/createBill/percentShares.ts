// The Shares of a percent bill, from what was typed for each person. In a file of
// its own because the create form (shares.ts) and the Charge line calculation
// (lib/charges) both use it, and the first also calls the second.
import { absSatang, addSatang, allocateByWeights, clampPercent, fromSatang, parseMoney, percentOfSatang, splitEqually, subtractSatang, toSatang } from "@/lib/money";
import type { PercentEntry } from "./types";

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

  if (!entries.some((entry) => hasValue(entry) || entry.required)) {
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
