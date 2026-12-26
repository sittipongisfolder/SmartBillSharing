// What stops a bill from being saved, as a list: every problem at once, each
// with the field it belongs to and today's sentence for the person.
import { formatAmount } from "@/lib/money";
import { isSelectableParticipant } from "./draftRows";
import { computeBill } from "./shares";
import { MAX_BILL_ITEMS, type BillInput, type Problem } from "./types";

/** "1234.50": the sentence has always shown an amount without a thousands comma. */
function plainAmount(amount: number): string {
  return formatAmount(amount).replace(/,/g, "");
}

export function validateBill(input: BillInput): Problem[] {
  const problems: Problem[] = [];
  const people = input.participants.filter(isSelectableParticipant);
  const computed = computeBill(input);

  if (!input.title.trim()) problems.push({ field: "title", message: "กรุณากรอกชื่อบิล" });
  if (!input.items.some((row) => row.name.trim())) {
    problems.push({ field: "items", message: "กรุณาเพิ่มรายการอาหารอย่างน้อย 1 รายการ" });
  }
  if (people.length === 0) {
    problems.push({ field: "participants", message: "กรุณาเลือก Participants อย่างน้อย 1 คน" });
  } else if (people.length === 1) {
    problems.push({ field: "participants", message: "ต้องมีผู้เข้าร่วมอย่างน้อย 2 คน ระบบนี้ใช้สำหรับหารบิล" });
  }
  // More would not all be kept, and the lines would no longer match the items.
  if (computed.charged && input.items.filter((row) => row.name.trim()).length > MAX_BILL_ITEMS) {
    problems.push({ field: "items", message: `บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด ยอดที่ปรับ หรือการปัดเศษ มีรายการได้ไม่เกิน ${MAX_BILL_ITEMS} รายการ` });
  }
  // The server keeps no bill without a priced item, whatever a fee or a typed total adds.
  if (computed.total.total > 0 && !(computed.total.itemsSum > 0) && input.items.some((row) => row.name.trim())) {
    problems.push({ field: "items", message: "ต้องมีรายการที่ใส่ราคาแล้วอย่างน้อย 1 รายการ" });
  }
  if (computed.chargeProblem) {
    // Rounding has its switch under the Bill total: its sentence stands there.
    const field = computed.chargeProblem.code === "rounding_negative_owner" ? "wholeBaht" : "charges";
    problems.push({ field, message: computed.chargeProblem.message });
  }
  const hasTotal = computed.total.total > 0;
  if (!hasTotal && !computed.chargeProblem) problems.push({ field: "total", message: "ยอดรวมต้องมากกว่า 0 บาท" });

  if (input.splitType === "percentage" && hasTotal && people.length >= 2) {
    if (computed.percentMissing) {
      problems.push({
        field: "percent",
        message: 'โหมด %: กรุณาใส่ "เปอร์เซ็นต์" หรือ "จำนวนเงิน" ให้ครบทุกคนที่เลือก',
      });
    } else if (computed.percentGap > 0) {
      problems.push({
        field: "shares",
        message: `ยอดของแต่ละคนรวมกันยังขาดอีก ${plainAmount(computed.percentGap)} บาท กรุณาแบ่งให้ครบก่อนบันทึก`,
      });
    } else if (computed.percentGap < 0) {
      problems.push({
        field: "shares",
        message: `ยอดของแต่ละคนรวมกันเกินยอดบิล ${plainAmount(-computed.percentGap)} บาท กรุณาแก้ก่อนบันทึก`,
      });
    }
  }

  return problems;
}
