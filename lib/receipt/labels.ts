// Which receipt lines are not something somebody ordered. Pure, and one list for
// the server's parsers and the review sheet.
//
// A word counts only as a whole word, and an everyday word only when it is what
// the line says: "Table B12" is no dish, "Vegetable Rice" and "Cashew Chicken" are.

/** Never part of a dish's name, wherever they stand. */
const ANYWHERE = /\b(?:sub\s*total|total|vat|vatable|tax|qty|promptpay|kplus|k\s*plus|edc|cashier|receipt|service\s*(?:charge|fee)|thank\s*you|see\s*you|powered\s*by|company\s*limited|co\.?\s*,?\s*ltd|amount\s*net|net\s*amount|discount|(?:delivery|packaging|platform)\s*(?:charge|fee))\b/i;

/** Everyday words: a label only when nothing but a number, a code or another such word stands beside them. */
const PLAIN = new Set("price amount service change cash card credit date time table queue order qr item items staff shop rounding charge take away takeaway dine in".split(" "));
const BESIDE = new Set("no number id code type paid pay payment out due list name".split(" "));
const CODE = /^[a-z]?\d[\w,]*$/i;

/** Word by word, so a long line costs no more than its length. */
function isPlainLabel(text: string): boolean {
  const words = text.toLowerCase().split(/[\s.:#%()/-]+/).filter(Boolean);
  return PLAIN.has(words[0]) && words.every((word) => PLAIN.has(word) || BESIDE.has(word) || CODE.test(word));
}

/** Thai is written without spaces: these start a label. */
const THAI_START = /^(?:รายการสินค้า|วันที่|เวลา|ยอดรวม|ยอดสุทธิ|ยอดชำระ|รวมทั้งสิ้น|รวมทั้งหมด|รวมเป็นเงิน|รวมเงิน|รวมสุทธิ|รวมราคา|ภาษี|เงินสด|รับเงิน|เงินทอน|ราคาก่อน|ก่อนภาษี|มูลค่าสินค้า|ค่าส่ง|ค่าจัดส่ง|ค่าบริการ|บริการ|ทั้งหมด|สุทธิ|ใบเสร็จ|ใบกำกับ|ปัดเศษ|ส่วนลด|ทานที่ร้าน|รับกลับบ้าน)/;
/** Dishes hold these too ("หมูทอนซิล", "ต้มยำรวม"), so only the word by itself. */
const THAI_ALONE = /^(?:รวม|ทอน)[\s:]*$/;

export function isReceiptLabel(line: string): boolean {
  const text = line.replace(/\s+/g, " ").trim();
  if (ANYWHERE.test(text) || THAI_START.test(text) || THAI_ALONE.test(text)) return true;
  return isPlainLabel(text);
}

export function isBadItemName(name: string): boolean {
  const text = name.replace(/\s+/g, " ").trim();
  if (text.length < 2 || /^\d+$/.test(text)) return true;
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(text) || /^\d{1,2}:\d{2}/.test(text)) return true;
  return isReceiptLabel(text);
}
