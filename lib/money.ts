// Money helpers. Amounts are baht with two decimals; the maths runs in whole
// satang so shares always add up to the total.

export function toSatang(baht: number): number {
  const n = Number(baht);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100);
}

export function fromSatang(satang: number): number {
  return satang / 100;
}

/**
 * Splits a total between `count` people so the shares sum to the total exactly.
 * Everyone gets the same amount rounded down; the satang left over go one each
 * to the first people. 100.00 / 3 gives 33.34, 33.33, 33.33.
 */
export function splitEqually(total: number, count: number): number[] {
  const n = Math.floor(count);
  if (!Number.isFinite(n) || n <= 0) return [];

  const totalSatang = toSatang(total);
  const base = Math.floor(totalSatang / n);
  const remainder = totalSatang - base * n;

  return Array.from({ length: n }, (_, index) => fromSatang(base + (index < remainder ? 1 : 0)));
}

/**
 * The shares of an equal bill that is edited. The same total for the same
 * people in the same order keeps the stored shares, when they add up: an edit of
 * the title or the note moves no satang, also where an older split put the odd
 * one on another person. Anything else is split anew.
 */
export function editedEqualShares(
  total: number,
  userIds: string[],
  stored: { total: number; people: Array<{ userId: string; amount: number }> } | null,
): number[] {
  const kept =
    stored !== null &&
    toSatang(stored.total) === toSatang(total) &&
    stored.people.length === userIds.length &&
    stored.people.every((p, index) => p.userId === userIds[index]) &&
    sharesMatchTotal(stored.people.map((p) => p.amount), total);
  return kept ? stored.people.map((p) => p.amount) : splitEqually(total, userIds.length);
}

/**
 * Money from a request: a number with at most two decimals, keeping its sign
 * so a check can refuse a negative. NaN when it is not a number at all.
 */
export function parseMoney(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : NaN;
}

/**
 * What a money field keeps of what was typed: digits and one point, at most
 * six whole digits and two decimals ("12." stays, so typing can go on).
 * A minus sign is dropped: no amount typed by a person is negative.
 */
export function normalizeMoneyText(raw: string): string {
  const cleaned = String(raw ?? "").replace(/[^\d.]/g, "");
  const [whole, ...rest] = cleaned.split(".");
  return cleaned.includes(".")
    ? `${whole.slice(0, 6) || "0"}.${rest.join("").slice(0, 2)}`
    : whole.slice(0, 6);
}

/** "1,234.50": two decimals and thousands separators, without a currency sign. */
export function formatAmount(amount: number): string {
  const n = Number(amount);
  return (Number.isFinite(n) ? n : 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** "฿1,234.50" */
export function formatBaht(amount: number): string {
  return `฿${formatAmount(amount)}`;
}

/**
 * Splits a total in proportion to `weights` so the shares sum to the total
 * exactly (largest-remainder method): each share is rounded down to a satang,
 * and the satang left over go to the largest fractions first, earlier rows
 * winning a tie. Weights of 50, 30, 20 on 100.01 give 50.01, 30.00, 20.00.
 * When no weight is positive nothing can be shared out and every share is 0.
 */
export function allocateByWeights(total: number, weights: number[]): number[] {
  return splitWithinCaps(toSatang(total), weights).map(fromSatang);
}

/**
 * allocateByWeights in whole satang, where nobody takes more than their cap:
 * what a person cannot carry goes one satang at a time to the next in the usual
 * order (largest fraction, then earlier row). When all caps together are too
 * small, the rest is handed out over them, so the sum always holds.
 */
export function splitWithinCaps(
  totalSatang: number,
  weights: number[],
  caps: number[] = weights.map(() => Infinity),
): number[] {
  const clean = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const weightSum = clean.reduce((s, w) => s + w, 0);
  if (!(weightSum > 0)) return clean.map(() => 0);

  const exact = clean.map((w) => (totalSatang * w) / weightSum);
  const floors = exact.map((x) => Math.floor(x + 1e-9));
  const order = exact
    .map((x, index) => ({ index, fraction: x - floors[index] }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index)
    .map(({ index }) => index)
    .filter((index) => clean[index] > 0);

  const parts = floors.map((x, index) => Math.min(x, Math.max(0, caps[index])));
  let left = totalSatang - parts.reduce((s, x) => s + x, 0);
  while (left > 0) {
    const roomy = order.filter((index) => parts[index] < caps[index]);
    for (const index of roomy.length > 0 ? roomy : order) {
      if (left <= 0) break;
      parts[index] += 1;
      left -= 1;
    }
  }
  return parts;
}

/** The part of an amount that a weight stands for, not rounded: only to compare with, never to store. */
export function proRataSatang(satang: number, weight: number, weights: number[]): number {
  return (satang * weight) / weights.reduce((s, w) => s + w, 0);
}

export type ItemShareInput = {
  /** The line total of the item. */
  price: number;
  /** Keys of the people who share this item; empty when nobody was picked. */
  assignedKeys: string[];
};

/**
 * Shares of a bill split by item. Each item is divided equally between the
 * people picked for it. Whatever the bill total holds beyond the items (a
 * service charge, VAT, or a discount when it is less) follows each person's
 * own items in proportion. An item nobody was picked for goes to the owner,
 * who paid the shop, and so does the difference when nobody has any item.
 * The shares sum to the total whenever `ownerKey` is one of `participantKeys`
 * (the owner is always on a bill).
 */
export function splitByItems(args: {
  total: number;
  items: ItemShareInput[];
  participantKeys: string[];
  ownerKey: string;
}): { shares: Record<string, number>; unassigned: number } {
  const { participantKeys, ownerKey } = args;
  const known = new Set(participantKeys);
  const satang: Record<string, number> = {};
  for (const key of participantKeys) satang[key] = 0;

  let unassignedSatang = 0;
  for (const item of args.items) {
    const price = toSatang(item.price);
    if (price <= 0) continue;
    const keys = Array.from(new Set(item.assignedKeys)).filter((k) => known.has(k));
    if (keys.length === 0) {
      unassignedSatang += price;
      continue;
    }
    splitEqually(fromSatang(price), keys.length).forEach((share, index) => {
      satang[keys[index]] += toSatang(share);
    });
  }

  const assignedSatang = participantKeys.reduce((s, k) => s + satang[k], 0);
  const totalSatang = toSatang(args.total);
  // What the people with items share once the owner has taken the items nobody
  // was picked for: more than their items (a service charge) or less (a
  // discount), never below zero.
  const forAssigned = Math.max(0, totalSatang - unassignedSatang);

  const shares: Record<string, number> = {};
  if (assignedSatang > 0) {
    const scaled = allocateByWeights(
      fromSatang(forAssigned),
      participantKeys.map((k) => satang[k]),
    );
    participantKeys.forEach((k, index) => {
      shares[k] = scaled[index] ?? 0;
    });
  } else {
    for (const key of participantKeys) shares[key] = 0;
  }

  const shared = participantKeys.reduce((s, k) => s + toSatang(shares[k]), 0);
  const rest = totalSatang - shared;
  if (rest > 0 && known.has(ownerKey)) {
    shares[ownerKey] = fromSatang(toSatang(shares[ownerKey]) + rest);
  }

  return { shares, unassigned: fromSatang(unassignedSatang) };
}

/** True when the amounts are all valid money and add up to the total exactly. */
export function sharesMatchTotal(amounts: unknown[], total: number): boolean {
  let sum = 0;
  for (const raw of amounts) {
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(n) || n < 0) return false;
    // More than two decimals is not an amount of money.
    if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return false;
    sum += Math.round(n * 100);
  }
  return sum === toSatang(total);
}

// Satang arithmetic. Whole satang in, whole satang out, so a caller outside this
// file never adds, multiplies or caps money with its own operators.

/** A signed amount of money in whole satang; NaN when it is not a number, or has more than two decimals. */
export function moneyInSatang(baht: unknown): number {
  if (typeof baht !== "number" || !Number.isFinite(baht)) return NaN;
  const satang = Math.round(baht * 100);
  return Math.abs(baht * 100 - satang) > 1e-6 ? NaN : satang;
}

/** The sum of whole satang amounts (0 for none). */
export function addSatang(...values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

/** a - b in satang; negative when b is more (a discount). */
export function subtractSatang(a: number, b: number): number {
  return a - b;
}

/** A unit price in satang times a whole quantity. */
export function multiplySatang(satang: number, count: number): number {
  return satang * count;
}

/** The amount, but never more than `max`. */
export function capSatang(satang: number, max: number): number {
  return Math.min(satang, max);
}

/** The amount without its sign. */
export function absSatang(satang: number): number {
  return Math.abs(satang);
}

/** A percent figure, not money: `part` of `total` in satang, to two decimals; 0 when the total is 0. */
export function percentOfSatang(part: number, total: number): number {
  return total > 0 ? parseMoney((part * 100) / total) : 0;
}

/** A percent kept between 0 and 100. */
export function clampPercent(percent: number): number {
  return Math.min(Math.max(percent, 0), 100);
}

/** `percent` (at most two decimals) of an amount in satang, half a satang rounded up: 7% of 1050 is 74. */
export function percentPartOfSatang(satang: number, percent: number): number {
  // Hundredths of a percent are whole, so the product is exact.
  return Math.round((satang * Math.round(percent * 100)) / 10_000);
}

/** The amount rounded to whole baht, in satang; half a baht goes up. */
export function nearestBahtSatang(satang: number): number {
  return Math.round(satang / 100) * 100;
}
