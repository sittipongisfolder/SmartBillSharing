/** Helpers the admin API routes share for reading filters and writing exports. */

/** The most audit rows one download holds, the newest first. */
export const AUDIT_EXPORT_LIMIT = 5000;

const DAY_MS = 24 * 60 * 60 * 1000;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A whole number from a query value, or `fallback` when it is not a number. */
export function toInt(value: string | null, fallback: number): number {
  if (value === null || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/** The moment the current day began in Bangkok (UTC+7). */
export function bangkokStartOfDay(now: Date = new Date()): Date {
  const shifted = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  return new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - BANGKOK_OFFSET_MS,
  );
}

/**
 * A `createdAt` range for days given as YYYY-MM-DD in Bangkok, both days
 * included. A value in any other shape is ignored; null when neither is usable.
 */
export function bangkokDayRange(from: string, to: string): { $gte?: Date; $lt?: Date } | null {
  const range: { $gte?: Date; $lt?: Date } = {};
  const start = bangkokMidnight(from);
  const end = bangkokMidnight(to);
  if (start) range.$gte = start;
  if (end) range.$lt = new Date(end.getTime() + DAY_MS);
  return range.$gte || range.$lt ? range : null;
}

/** Midnight in Bangkok on a YYYY-MM-DD day, or null for any other text or a day that does not exist. */
function bangkokMidnight(day: string): Date | null {
  if (!ISO_DAY.test(day)) return null;
  const d = new Date(`${day}T00:00:00+07:00`);
  if (Number.isNaN(d.getTime())) return null;
  // 2026-02-30 would roll over to 2 March: read the day back to refuse it.
  const back = new Date(d.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
  return back === day ? d : null;
}

/**
 * One CSV cell, quoted. A cell that would start with = + - @ (or a tab or
 * carriage return) gets a leading apostrophe so a spreadsheet shows it as text
 * instead of running it as a formula.
 */
export function csvCell(value: unknown): string {
  const text =
    value === null || value === undefined ? "" : typeof value === "string" ? value : value instanceof Date ? value.toISOString() : JSON.stringify(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}
