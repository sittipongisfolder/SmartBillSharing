// The one rule for which opened bills keep their money as it was made, so that
// an edit changes only the title and the note. The edit sheet asks it to choose
// what to send, PATCH /api/bills/[billId] to refuse the rest. Safe in the browser.

import { idOf } from "@/lib/billAccess";
import { hasCharges } from "@/lib/chargeView";

export type FixedMoney = "guests" | "charges" | "by_item";

/** Why the money is fixed; null when it can be edited. Ids may be text, ObjectIds or populated documents. */
export function fixedMoney(bill: {
  splitType: string;
  participants: Array<{ kind?: string; userId?: unknown; guestId?: unknown }>;
  chargeLines?: unknown;
  wholeBaht?: unknown;
}): FixedMoney | null {
  if (bill.participants.some((p) => p.kind === "guest" || p.kind === "guest_placeholder" || idOf(p.guestId))) return "guests";
  if (hasCharges(bill)) return "charges";
  return bill.splitType === "personal" ? "by_item" : null;
}

const NOTE: Record<FixedMoney, string> = {
  guests: "บิลนี้มี Guest จึงแก้ได้เฉพาะชื่อบิลและหมายเหตุ",
  charges: "บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด การปรับยอด หรือการปัดเศษ แก้ได้เฉพาะชื่อบิลและหมายเหตุ",
  by_item: "บิลแบบตามรายการแก้ได้เฉพาะชื่อบิลและหมายเหตุ",
};

/** What the edit sheet says about it before anything is sent. */
export function fixedMoneyNote(reason: FixedMoney, splitType: string): string {
  const picked = reason !== "charges" && splitType === "personal" ? " ยอดของแต่ละคนผูกกับรายการที่เลือกตอนสร้าง" : "";
  return `${NOTE[reason]}${picked} ถ้ารายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่`;
}
