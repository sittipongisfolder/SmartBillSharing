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
