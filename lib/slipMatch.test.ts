import { describe, expect, it } from "vitest";
import { maskedMatch, namesSomebodyElse } from "@/lib/slipMatch";

describe("maskedMatch, same length", () => {
  it("accepts a phone whose shown digits match", () => {
    expect(maskedMatch("086xxx7894", "0861237894")).toBe(true);
    expect(maskedMatch("086-xxx-7894", "086 123 7894")).toBe(true);
  });

  it("refuses a phone that differs in a shown digit", () => {
    expect(maskedMatch("086xxx7894", "0861237895")).toBe(false);
    expect(maskedMatch("086xxx7894", "0961237894")).toBe(false);
  });

  it("accepts a bank account whose shown middle digits match", () => {
    // xxx-x-x3109-x is ten characters: digits 6-9 are 3109
    expect(maskedMatch("xxx-x-x3109-x", "1234531097")).toBe(true);
  });

  it("refuses a bank account whose middle digits differ", () => {
    expect(maskedMatch("xxx-x-x3109-x", "1234567890")).toBe(false);
  });

  it("refuses a mask of the right length that shows no digit, or too few", () => {
    // Ten x's have the length of every phone number: that proves nothing.
    expect(maskedMatch("xxxxxxxxxx", "0861237894")).toBe(false);
    expect(maskedMatch("xxxxxxx894", "0861237894")).toBe(false);
  });

  it("compares unmasked numbers exactly", () => {
    expect(maskedMatch("0861237894", "0861237894")).toBe(true);
    expect(maskedMatch("0861237894", "0861237890")).toBe(false);
  });
});

describe("maskedMatch, different length", () => {
  it("refuses a number that does not hold the shown digits", () => {
    // A mask starting and ending with x used to match every number.
    expect(maskedMatch("xxx-x-x3109-x", "123456789012")).toBe(false);
  });

  it("accepts a longer number that holds the shown digits in place", () => {
    expect(maskedMatch("xxx-x-x3109-x", "123456310975")).toBe(true);
  });

  it("keeps the first and last shown digits anchored", () => {
    expect(maskedMatch("086xxxx7894", "0861237894")).toBe(true);
    expect(maskedMatch("086xxxx7894", "9861237894")).toBe(false);
    expect(maskedMatch("086xxxx7894", "0861237899")).toBe(false);
  });

  it("refuses when the slip shows fewer than four digits", () => {
    expect(maskedMatch("xxxxxx12", "99999999912")).toBe(false);
    expect(maskedMatch("xxxxxxxxxxxxx", "0861237894")).toBe(false);
  });
});

describe("maskedMatch, missing values", () => {
  it("refuses an empty mask or number", () => {
    expect(maskedMatch("", "0861237894")).toBe(false);
    expect(maskedMatch("086xxx7894", "")).toBe(false);
  });
});

describe("namesSomebodyElse (#4)", () => {
  it.each<[string, string, Array<string | undefined>]>([
    ["the documented Thai form", "ธนาคาร กสิกร", ["นาย ธนาคาร ก", "Mr. Thanakarn K"]],
    ["no title on the slip", "น.ส. กสิกร รักไทย", ["กสิกร ร", "KASIKORN R"]],
    ["the owner typed English", "Kasikorn Rakthai", ["กสิกร ร", "KASIKORN R"]],
    ["a title without a space", "นายสมชาย ใจดี", ["นาย สมชาย ใ"]],
    ["another title", "นางสาวสมหญิง ใจดี", ["นาง สมหญิง ใ"]],
    ["น.ส. without a space", "สมหญิง ใจดี", ["น.ส.สมหญิง ใ"]],
    ["a name that begins like a title", "นายิกา ดีงาม", ["น.ส. นายิกา ด"]],
    ["another one", "นางนวล ดีงาม", ["นางนวล ด"]],
    ["an English name that begins like a title", "Mrigank Rao", ["MR. MRIGANK R"]],
    ["a name cut short", "สมชาย ใจดี", ["นาย สมช"]],
    ["a masked first name", "Somchai Jaidee", ["MR. SOMXXXX J"]],
    ["a masked first name with stars", "สมชาย ใจดี", ["นาย สม*** ใ***"]],
    ["one mistyped letter", "Somchai Jaidee", ["MR. SOMCHAY J"]],
    ["a surname that changed", "สมหญิง ใจดี", ["นาง สมหญิง ร"]],
    ["only the other script", "Somchai Jaidee", ["นาย วิชัย ก"]],
    ["one of the two names agrees", "สมชาย ใจดี", ["นาย สมชาย ใ", "MR. WICHAI K"]],
    ...["ว่าที่ ร.ต. สมชาย ใ", "ร.ต.อ. สมชาย ใ", "ร.ต.อ.สมชาย ใ", "ดร. สมชาย ใ", "ดร.สมชาย ใ", "นพ. สมชาย ใ", "ม.ล. สมชาย ใ"].map(
      (slip): [string, string, string[]] => [`a rank or title: ${slip}`, "สมชาย ใจดี", [slip]],
    ),
    ["an English title", "Somchai Jaidee", ["DR. SOMCHAI J"]],
    ["คุณ typed close up", "คุณสมชาย ใจดี", ["นาย สมชาย ใ"]],
    ["Dr. typed", "Dr. Somchai Jaidee", ["MR. SOMCHAI J"]],
    ["the surname typed first", "ใจดี สมชาย", ["นาย สมชาย ใ"]],
    ["a firm", "บริษัท สยามฟู้ด จำกัด", ["บจก. สยามฟู้ด"]],
    ["a firm under another name", "สมชาย ใจดี", ["ร้าน เจ๊แดง"]],
    ["ํา for ำ", "คำปัน ดีงาม", ["นาย ค\u0E4D\u0E32ปัน ด"]],
    ["ํ้า for ้ำ", "น้ำฝน ดีงาม", ["น.ส. น\u0E4D\u0E49\u0E32ฝน ด"]],
    ["เเ for แ", "แดง ดีงาม", ["นาย \u0E40\u0E40ดง ด"]],
    ["a hidden name", "สมชาย ใจดี", ["***"]],
    ["no name on the slip", "สมชาย ใจดี", [undefined, ""]],
    ["no account name", "", ["นาย วิชัย ก"]],
  ])("does not refuse: %s", (_case, accountName, slip) => expect(namesSomebodyElse(accountName, slip)).toBe(false));

  it.each<[string, string, Array<string | undefined>]>([
    ["another Thai name", "สมชาย ใจดี", ["นาย วิชัย ก", "MR. WICHAI K"]],
    ["the same title, another name", "นายสมชาย ใจดี", ["นาย วิชัย ใ"]],
    ["short names under a title written close up", "นายสม ใจดี", ["นายชม ใ"]],
    ["a name that begins like the slip's title", "นางนวล ดีงาม", ["นาง สมหญิง ใ"]],
    ["a rank in front of another name", "สมชาย ใจดี", ["ร.ต.อ. วิชัย ก"]],
    ["คุณ in front of both", "คุณ สมชาย", ["คุณ วิชัย"]],
    ["another English name", "Somchai Jaidee", ["นาย วิชัย ก", "MR. WICHAI K"]],
    ["names that begin alike", "สมชาย ใจดี", ["นาย สมศักดิ์ ใ"]],
    ["a masked other name", "Somchai Jaidee", ["MR. WICXXX K"]],
  ])("refuses: %s", (_case, accountName, slip) => expect(namesSomebodyElse(accountName, slip)).toBe(true));
});
