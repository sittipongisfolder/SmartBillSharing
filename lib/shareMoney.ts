// What a screen shows for a person's share once something was counted as paid:
// the difference still due, or the amount to hand back. The rule itself is in
// lib/billStatus.ts; this says it in the screens' words.

import { paidAndDue, type ShareRow } from "@/lib/billStatus";
import { formatAmount, fromSatang, subtractSatang, toSatang } from "@/lib/money";

/** The fields of a row the money is read from, as stored or as a route answers them. */
export type MoneyRow = Pick<ShareRow, "amount" | "paidAmount" | "paymentStatus">;

export type ShareMoney = {
  /** The part of the share counted as received. */
  paidAmount: number;
  /** What the person still has to send. */
  due: number;
  /** What the owner has to hand back. */
  overpaid: number;
  /** Something was counted, and something is still due. */
  partlyPaid: boolean;
};

export function shareMoney(row: MoneyRow, ownersOwn = false): ShareMoney {
  const { paidAmount, due } = paidAndDue(row, ownersOwn);
  const over = subtractSatang(toSatang(paidAmount), toSatang(Number(row.amount)));
  return { paidAmount, due, overpaid: fromSatang(Math.max(0, over)), partlyPaid: paidAmount > 0 && due > 0 };
}

/** The line beside a share, in its parts; none for a person who paid exactly the share, or nothing. */
export function paidSoFarParts({ paidAmount, due, overpaid, partlyPaid }: ShareMoney): string[] {
  if (partlyPaid) return [`จ่ายแล้ว ${formatAmount(paidAmount)}`, `ค้างอีก ${formatAmount(due)}`];
  if (overpaid > 0) return [`จ่ายเกิน ${formatAmount(overpaid)}`, "ต้องคืน"];
  return [];
}

/** What saving a new share would mean for a person with money counted; "" when nothing changes hands. */
export function editedShareText({ due, overpaid, partlyPaid }: ShareMoney): string {
  if (partlyPaid) return `ค้างจ่ายเพิ่ม ${formatAmount(due)}`;
  if (overpaid > 0) return `จ่ายเกินจะต้องคืน ${formatAmount(overpaid)}`;
  return "";
}
