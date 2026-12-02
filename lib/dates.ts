// Dates as a person in Thailand reads them, whatever time zone the device or
// the server is in.

const BANGKOK = "Asia/Bangkok";

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "2 ธ.ค. 2569" */
export function formatThaiDate(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: BANGKOK,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

/** "2 ธ.ค. 2569 14:05" */
export function formatThaiDateTime(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: BANGKOK,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/** "เมื่อสักครู่", "5 นาทีที่แล้ว", "3 วันที่แล้ว"; a date once it is older than a week. */
export function timeAgo(value: string | number | Date | null | undefined, now: Date = new Date()): string {
  const date = toDate(value);
  if (!date) return "-";
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return "เมื่อสักครู่";
  if (minutes < 60) return `${minutes} นาทีที่แล้ว`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ชั่วโมงที่แล้ว`;
  const days = Math.floor(hours / 24);
  if (days <= 7) return `${days} วันที่แล้ว`;
  return formatThaiDate(date);
}

/** The calendar day in Bangkok, "2026-12-02", for comparing two moments by day. */
export function bangkokDayKey(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: BANGKOK,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
