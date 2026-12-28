// The order screen of a food delivery app (GrabFood, LINE MAN, ...). Pure.
//
// It differs from a shop's receipt in three ways: whole baht ("฿189", "13 บาท"),
// an amount on the line under its label, and a price struck through beside the
// one that counts. Here it becomes items and lines the receipt readers know;
// whether the read is right is still for the total to prove (reconcile.ts).
import { cleanSpaces, round2, toNumber, type ReceiptItem } from "./amounts";
import { isBadItemName, isReceiptLabel } from "./labels";
import { isSummaryLabel } from "./summary";

export type AppScreen = {
  items: ReceiptItem[];
  /** The lines under the items, one label and one amount with two decimals each. */
  summary: string;
  /** Every item has its quantity printed, so its name and its number are sure. */
  counted: boolean;
  /** A part was paid with a wallet, points or the like: the total is not what the order cost. */
  partPaid: boolean;
};

const DELIVERY = /ค่า(?:จัด)?ส่ง|delivery\s*fee|grab\s*food|line\s*man|food\s*panda|shopee\s*food|robinhood/i;

/** An amount at the end of a line. Plain digits are money only where the line says so. */
const AMOUNT_AT_END = /(?:^|\s|(?<=[฿:]))([-−–]?\s*(?:฿|THB)?\s*[-−–]?\s*)((?:\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.\d{1,2})?)\s*(฿|บาท|THB|\.-)?$/i;
const QTY_FIRST = /^(\d{1,2})\s*[x×]\s*(?=\S)|^[x×]\s*(\d{1,2})\s+/i;
const QTY_LAST = /\s*\(?[x×]\s*(\d{1,2})\)?$/i;
const QTY_ALONE = /^(\d{1,2})\s*[x×]$|^[x×]\s*(\d{1,2})$/i;
/** What a person paid a part with, not what the food cost less: the total then is not the bill's. */
const PAID_WITH = /point|coin|แต้ม|คะแนน|พอยท์|wallet|วอลเล็ท|gift|บัตรของขวัญ|มัดจำ|เครดิต|credit|จ่ายแล้ว/i;
/** The apps' own words for a line under the items. A shop may sell a "คูปองอาหาร", so they count on such a screen only. */
const APP_LABEL = /^(?:ราคารวม|ค่าอาหาร|ค่าธรรมเนียม|ค่าแพลตฟอร์ม|ส่งฟรี|คูปอง|โค้ดลด|ลดค่า|ยอดที่ต้องชำระ|voucher|free\s*delivery|small\s*order)/i;
/** The names under which the apps take something off for their members. */
const MEMBER = /\bvip\b|unlimited/i;
/** Numbers under the items that are not money. */
const NOT_MONEY = /#|เลขที่|หมายเลข|วันที่|เวลา|โทร|order|\bno\b|\btel\b/i;

const isSum = (label: string) => APP_LABEL.test(label) || isSummaryLabel(label);
const hasQuantity = (label: string) => QTY_FIRST.test(label) || QTY_LAST.test(label);

/** A line under the items in the words summary.ts knows; a word unknown to both stays, and then nothing is proven. */
function summaryLine(label: string, amount: number): string {
  let name = label.replace(/\d+\.\d{2}/g, "");
  if (PAID_WITH.test(name)) name = "จ่ายด้วยวิธีอื่น";
  else if (/^(?:ราคารวม|ค่าอาหาร)/.test(name)) name = "รวมค่าอาหาร";
  else if (amount < 0 && MEMBER.test(name)) name = `ส่วนลด ${name}`;
  return `${name} ${amount.toFixed(2)}`;
}

type Line = { label: string; amounts: number[] };

/** Splits "ชาเย็น ฿84 ฿59" into its label and its amounts. */
function lineOf(raw: string, underItems: boolean): Line {
  let label = cleanSpaces(raw.replace(/~~|\*\*|<[^>]+>/g, " ")).replace(/^[-•·]\s+(?=\D)/, "");
  const amounts: number[] = [];
  for (;;) {
    const match = AMOUNT_AT_END.exec(label);
    if (!match) break;
    const before = label.slice(0, match.index).trim();
    const marked = /฿|THB/i.test(match[1]) || match[3] !== undefined || /\.\d{2}$/.test(match[2]);
    // "ค่าจัดส่ง 13" and a line of nothing but "120" are amounts; "ชุด 2" and "5" are not.
    // Under the items a number beside an unknown word may be money too: then the sum has to account for it.
    const mayBe = before === "" ? match[2].length > 1 : isSum(before) || (underItems && !NOT_MONEY.test(before));
    if (!marked && !mayBe) break;
    amounts.unshift((/[-−–]/.test(match[1]) ? -1 : 1) * toNumber(match[2]));
    label = before;
  }
  return { label: label.replace(/[:\s]+$/, ""), amounts };
}

/** Beside a struck-through price stands the one that counts, and it is the lower. */
const counting = (amounts: number[]) => amounts.reduce((low, amount) => (Math.abs(amount) < Math.abs(low) ? amount : low));

function itemOf(label: string, amount: number): { item: ReceiptItem; counted: boolean } | null {
  const first = QTY_FIRST.exec(label);
  const last = first ? null : QTY_LAST.exec(label);
  const qty = Number(first?.[1] ?? first?.[2] ?? last?.[1] ?? 1);
  const name = cleanSpaces(first ? label.slice(first[0].length) : last ? label.slice(0, last.index) : label);
  if (!(qty > 0) || amount < 0 || isBadItemName(name)) return null;
  // The amount beside "2x" is for both.
  return { item: { name: name.slice(0, 80), qty, unit_price: round2(amount / qty), line_total: round2(amount) }, counted: first !== null || last !== null };
}

/** The screen's items and sums, or null when this is not such a screen or its lines cannot be told apart. */
export function readAppScreen(text: string): AppScreen | null {
  if (!DELIVERY.test(text)) return null;
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");

  const items: ReceiptItem[] = [];
  const summary: string[] = [];
  let counted = true;
  let partPaid = false;
  /** The label that waits for the amount on the next line. */
  let waiting: string | null = null;
  /** "2x" on a line of its own, for the name under it. */
  let quantity = "";
  for (const line of lines) {
    const { label: printed, amounts } = lineOf(line, summary.length > 0);
    const alone = amounts.length === 0 ? QTY_ALONE.exec(printed) : null;
    if (alone) {
      quantity = `${alone[1] ?? alone[2]}x `;
      continue;
    }
    const label = quantity !== "" && printed !== "" ? quantity + printed : printed;
    if (printed !== "") quantity = "";
    if (amounts.length === 0) {
      // Under "2x ข้าวผัด" may stand what was asked for with it ("ไม่เผ็ด").
      const waits: boolean = waiting !== null && (hasQuantity(waiting) || isSum(waiting));
      // Two dishes for one price ("2x ข้าวผัด", "1x ไข่ดาว", "฿120"): which is which is not known here.
      if (waits && hasQuantity(label)) counted = false;
      if (!waits || hasQuantity(label) || isSum(label)) waiting = label;
      continue;
    }
    const own: string = label || (waiting ?? "");
    waiting = null;
    // An amount that belongs to nothing: the labels and the amounts stand apart.
    if (own === "") return null;
    const amount = counting(amounts);
    if (summary.length > 0 || isSum(own) || isReceiptLabel(own)) {
      partPaid ||= amount < 0 && PAID_WITH.test(own);
      summary.push(summaryLine(own, amount));
      continue;
    }
    const read = itemOf(own, amount);
    if (!read) return null;
    items.push(read.item);
    counted &&= read.counted;
  }
  return items.length > 0 && summary.length > 0 ? { items, summary: summary.join("\n"), counted, partPaid } : null;
}
