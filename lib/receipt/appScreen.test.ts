import { describe, expect, it, vi } from "vitest";
import { readAppScreen } from "./appScreen";
import { readReceipt, type ModelRead } from "./scan";
import { normalizeRawTextForParsing } from "./text";

// Order screens made up for these tests (#96), in the forms an app prints:
// whole baht, the mark before or after, the amount beside or under its label.
const NOTHING: ModelRead = { title: null, items: [], total: null };
async function scan(text: string, answer: ModelRead = NOTHING, markup = text) {
  const askModel = vi.fn(async () => answer);
  const result = await readReceipt(normalizeRawTextForParsing(text), markup, askModel);
  return {
    asked: askModel.mock.calls.length > 0,
    proven: result?.proven,
    title: result?.read.title,
    total: result?.read.total,
    items: result?.read.items.map((i) => `${i.qty} ${i.name} ${i.line_total}`),
    charges: result?.read.charges.map((c) => `${c.kind} ${c.name} ${c.value}`),
  };
}

const UNDER = ["GrabFood", "ครัวตัวอย่าง", "สรุปคำสั่งซื้อ", "1x ข้าวผัดกุ้ง", "ไม่เผ็ด", "฿120", "2x ชาเย็น", "฿90", "ราคารวม", "฿210", "ค่าจัดส่ง", "฿13", "ส่วนลด", "-฿40", "รวมทั้งหมด", "฿183"].join("\n");

describe("a delivery app's order screen", () => {
  it("reads whole baht under each label, without asking the text model", async () => {
    expect(await scan(UNDER)).toEqual({
      asked: false, proven: true, title: "ครัวตัวอย่าง", total: 183,
      items: ["1 ข้าวผัดกุ้ง 120", "2 ชาเย็น 90"],
      charges: ["fee ค่าจัดส่ง 13", "food_discount ส่วนลด 40"],
    });
  });

  it("reads amounts beside their labels, and takes a delivery discount off the fee", async () => {
    const text = "LINE MAN\nครัวตัวอย่าง\n1 x เส้นเล็กน้ำตก 60 บาท\n2 x ลูกชิ้นปิ้ง 80 บาท\nค่าอาหาร 140 บาท\nค่าส่ง 22 บาท\nส่วนลดค่าส่ง -10 บาท\nคูปอง -20.45 บาท\nยอดชำระ 131.55 บาท";
    expect(await scan(text)).toMatchObject({
      asked: false, proven: true, total: 131.55,
      items: ["1 เส้นเล็กน้ำตก 60", "2 ลูกชิ้นปิ้ง 80"],
      charges: ["fee ค่าส่ง 22", "fee_discount ลดค่าส่ง 10", "food_discount ส่วนลด 20.45"],
    });
  });

  it.each([
    ["the mark after the amount", "1x Rice 120฿\n1x Tea 45฿\nDelivery fee 15฿\nTotal 180฿", ["fee Delivery fee 15"]],
    ["THB in front", "1x Rice THB 120\n1x Tea THB 45\nDelivery Fee THB 15\nTotal THB 180", ["fee Delivery Fee 15"]],
    ["two decimals", "1x Rice ฿120.00\n1x Tea ฿45.00\nDelivery fee ฿15.00\nTotal ฿180.00", ["fee Delivery fee 15"]],
    ["no mark beside a known label", "1x Rice ฿120\n1x Tea ฿45\nค่าจัดส่ง 15\nยอดรวม 180", ["fee ค่าจัดส่ง 15"]],
    ["the quantity after the name", "Rice x1 ฿120\nTea (x1) ฿45\nค่าจัดส่ง ฿15\nยอดรวม ฿180", ["fee ค่าจัดส่ง 15"]],
    ["the quantity on its own line", "1x\nRice\n฿120\n1x\nTea\n฿45\nค่าจัดส่ง ฿15\nยอดรวม ฿180", ["fee ค่าจัดส่ง 15"]],
    ["a struck-through price before the real one", "1x Rice ฿150 ฿120\n1x Tea ~~฿60~~ ฿45\nค่าจัดส่ง ฿30 ฿15\nยอดรวม ฿180", ["fee ค่าจัดส่ง 15"]],
    ["free delivery", "1x Rice ฿120\n1x Tea ฿60\nค่าจัดส่ง ฿30 ฿0\nยอดรวม ฿180", []],
    ["a small-order fee and a platform fee", "1x Rice ฿120\n1x Tea ฿35\nค่าจัดส่ง ฿10\nค่าธรรมเนียมแพลตฟอร์ม ฿5\nค่าธรรมเนียมออเดอร์เล็ก ฿10\nยอดรวม ฿180", ["fee ค่าจัดส่ง 10", "fee ค่าธรรมเนียมแพลตฟอร์ม 5", "fee ค่าธรรมเนียมออเดอร์เล็ก 10"]],
    ["a member's discount", "1x Rice ฿120\n1x Tea ฿65\nค่าจัดส่ง ฿15\nVIP -฿20\nยอดรวม ฿180", ["fee ค่าจัดส่ง 15", "food_discount ส่วนลด 20"]],
    ["another word for the total", "1x Rice ฿120\n1x Tea ฿45\nค่าจัดส่ง ฿15\nยอดที่ต้องชำระ ฿180", ["fee ค่าจัดส่ง 15"]],
    ["a delivery discount larger than the fee is off the food", "1x Rice ฿120\n1x Tea ฿65\nค่าจัดส่ง ฿15\nส่วนลดค่าส่ง -฿20\nยอดรวม ฿180", ["fee ค่าจัดส่ง 15", "food_discount ส่วนลด 20"]],
  ])("%s", async (_case, text, charges) => {
    const read = await scan(`GrabFood\n${text}`);
    expect(read).toMatchObject({ asked: false, proven: true, total: 180, charges });
    expect(read.items).toHaveLength(2);
    expect(read.items?.map((i) => i.split(" ").slice(0, 2).join(" "))).toEqual(["1 Rice", "1 Tea"]);
  });

  it("asks the model for the names when no quantity is printed, and proves its answer with the fees", async () => {
    const text = "GrabFood\nชาเย็น\nหวานน้อย\n฿45\nค่าจัดส่ง\n฿13\nยอดรวม\n฿58";
    const model = { title: null, items: [{ name: "ชาเย็น", qty: 1, unit_price: 45, line_total: 45 }], total: 58 };
    expect(await scan(text, model)).toMatchObject({ asked: true, proven: true, total: 58, items: ["1 ชาเย็น 45"], charges: ["fee ค่าจัดส่ง 13"] });
  });

  it("does not call a read proven when a dish is missing", async () => {
    const text = UNDER.replace("2x ชาเย็น\n฿90\n", "").replace("ราคารวม\n฿210\n", "");
    expect(await scan(text)).toMatchObject({ asked: true, proven: false, total: 183 });
  });

  // The total printed is then not what the food cost the group.
  it.each(["Points", "ส่วนลดจากคะแนน", "GrabPay Wallet", "บัตรของขวัญ", "มัดจำ", "เพื่อนจ่ายแล้ว", "Something new"])("does not take a part paid with %s for a discount", async (label) => {
    expect(await scan(`GrabFood\n1x Rice ฿120\nค่าจัดส่ง ฿15\n${label} -฿20\nยอดรวม ฿115`)).toMatchObject({ asked: true, proven: false });
  });

  it.each(["Gift Voucher", "ส่วนลด GrabPay Wallet"])("nor with two decimals and the model's answer: %s", async (label) => {
    const model = { title: null, items: [{ name: "Rice", qty: 1, unit_price: 120, line_total: 120 }], total: 33 };
    expect(await scan(`GrabFood\n1x Rice ฿120.00\nค่าจัดส่ง ฿13.00\n${label} -฿100.00\nTotal ฿33.00`, model)).toMatchObject({ proven: false });
  });

  it("asks when two dishes stand above one price", async () => {
    expect(await scan("GrabFood\n2x ข้าวผัด\n1x ไข่ดาว\n฿120\nค่าจัดส่ง ฿15\nยอดรวม ฿135")).toMatchObject({ asked: true });
  });

  it("does not pass over a number without a mark under the total", async () => {
    expect(await scan("GrabFood\n1x Rice ฿120\nค่าจัดส่ง ฿15\nยอดรวม ฿135\nบรรจุภัณฑ์ 10\nจ่ายจริง 145")).toMatchObject({ asked: true, proven: false });
    expect(await scan("GrabFood\n1x Rice ฿120\nค่าจัดส่ง ฿15\nยอดรวม ฿135\nทิปไรเดอร์ 5")).toMatchObject({ asked: true, proven: false });
    expect(await scan("GrabFood\n1x Rice ฿120\nค่าจัดส่ง ฿15\nยอดรวม ฿135\nเลขที่คำสั่งซื้อ 4521")).toMatchObject({ asked: false, proven: true });
  });

  it("leaves a screen whose amounts stand apart from their labels to the model", () => {
    expect(readAppScreen("GrabFood\n1x Rice\nค่าจัดส่ง\nยอดรวม\n฿120\n฿15\n฿135")).toBeNull();
  });

  it("leaves a shop's receipt to the shop's reader", async () => {
    expect(readAppScreen("ครัวตัวอย่าง\n1 ข้าวผัด 120.00\nรวม 120.00")).toBeNull();
    const table = "<table><tr><td>2</td><td>Robinhood Burger</td><td>240.00</td></tr></table>\n";
    const lines = "2  Robinhood Burger  240.00\n";
    const rest = "ค่าส่ง 30.00\nTotal 270.00\nสั่งได้ที่ GrabFood";
    expect(await scan(lines + rest, NOTHING, table + rest)).toMatchObject({ asked: false, proven: true, total: 270, items: ["2 Robinhood Burger 240"], charges: ["fee ค่าส่ง 30"] });
  });

  it("keeps a shop's lines that begin like an app's", async () => {
    expect(await scan("ครัวตัวอย่าง\nค่าอาหาร 500.00\nค่าเครื่องดื่ม 200.00\nรวม 700.00")).toMatchObject({ proven: true, items: ["1 ค่าอาหาร 500", "1 ค่าเครื่องดื่ม 200"] });
  });
});
