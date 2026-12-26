// Thai labels for stored values, so a page never shows "equal" or "unpaid".

const SPLIT_TYPE_LABELS: Record<string, string> = {
  equal: "หารเท่ากัน",
  percentage: "ตามสัดส่วน",
  personal: "ตามรายการ",
};

/** The ways of splitting, in the order every screen lists them (#100): most used first. */
export const SPLIT_TYPE_ORDER = ["equal", "personal", "percentage"] as const;

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  unpaid: "ยังไม่จ่าย",
  pending: "รอดำเนินการ",
  paid: "จ่ายแล้ว",
};

export function splitTypeLabel(value: unknown): string {
  const key = String(value ?? "");
  return SPLIT_TYPE_LABELS[key] ?? (key || "-");
}

export function paymentStatusLabel(value: unknown): string {
  const key = String(value ?? "");
  return PAYMENT_STATUS_LABELS[key] ?? (key || "-");
}
