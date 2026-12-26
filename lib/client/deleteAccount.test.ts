import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/client/api";
import { deleteView, mustBeDone, refusalLine, refusalOf } from "@/lib/client/deleteAccount";

const EMAIL = "Ann@example.com";
const BILLS = [{ id: "b1", title: "ข้าวมันไก่" }, { id: "b2", title: "" }];
const refused = (status: number, more: object = {}, error = "ลบไม่ได้") =>
  refusalOf(new ApiError(error, status, { ok: false, error, ...more }));
const view = (more: Partial<Parameters<typeof deleteView>[0]> = {}) =>
  deleteView({ typed: EMAIL, email: EMAIL, running: false, deleted: false, refusal: null, ...more });

describe("the delete button", () => {
  it("is on for the exact email only: capitals and spaces count", () => {
    expect(view().canSend).toBe(true);
    for (const typed of ["", " ", "ann@example.com", "ANN@EXAMPLE.COM", ` ${EMAIL}`, `${EMAIL} `, "Ann@example.co", "bob@example.com"])
      expect([typed, view({ typed }).canSend]).toEqual([typed, false]);
  });

  it("is off for an account that has no email to compare", () => {
    expect(view({ typed: "", email: "" }).canSend).toBe(false);
  });

  it("is off while the request runs", () => {
    expect(view({ running: true }).canSend).toBe(false);
  });

  it("says that the email differs once something is typed, not on an empty field", () => {
    expect([view({ typed: "" }).mismatch, view({ typed: "ann" }).mismatch, view().mismatch]).toEqual([false, true, false]);
  });
});

describe("a refusal", () => {
  it("shows the server's words and nothing else", () => {
    const text = "ลบรูปไม่สำเร็จ บัญชีจึงยังไม่ถูกลบ กรุณาสั่งลบอีกครั้ง · ข้อมูลบางส่วนถูกลบไปแล้ว";
    expect(refused(502, { changed: true, bills: BILLS }, text).text).toBe(text);
  });

  it.each([409, 502, 503, 500, 400])("lists the bills of a %i that sends them", (status) => {
    expect(refused(status, { bills: BILLS }).bills).toEqual([
      { id: "b1", title: "ข้าวมันไก่" },
      { id: "b2", title: "(ไม่มีชื่อ)" },
    ]);
  });

  it("lists nothing when no bills came, or something else did", () => {
    expect(refused(409).bills).toEqual([]);
    expect(refused(409, { bills: "x" }).bills).toEqual([]);
    expect(refused(409, { bills: [null, 3, { title: "no id" }] }).bills).toEqual([]);
    expect(refusalOf(new TypeError("x")).bills).toEqual([]);
  });

  it.each([409, 500, 502, 503, 504, 0])("can be sent again after %i with the email still typed", (status) => {
    expect(view({ refusal: refused(status, { changed: true, bills: BILLS }) }).canSend).toBe(true);
  });

  it("still needs the exact email to be sent again", () => {
    expect(view({ refusal: refused(502), typed: "ann@example.com" }).canSend).toBe(false);
  });

  it.each([401, 403, 404])("is final after %i", (status) => {
    expect(view({ refusal: refused(status) }).canSend).toBe(false);
  });

  it("is one line with the bills named, for an Admin who has left the page", () => {
    expect(refusalLine(refused(409, { bills: BILLS }, "มียอดค้าง"), "แอน")).toBe("ลบบัญชี แอน: มียอดค้าง (ข้าวมันไก่, (ไม่มีชื่อ))");
    expect(refusalLine(refused(503, {}, "ไม่ว่าง"), "แอน")).toBe("ลบบัญชี แอน: ไม่ว่าง");
    const five = ["a", "b", "c", "d", "e"].map((id) => ({ id, title: id }));
    expect(refusalLine(refused(409, { bills: five }, "x"), "แอน")).toBe("ลบบัญชี แอน: x (a, b, c และอีก 2 บิล)");
  });
});

describe("an account that is deleted already", () => {
  it("can be sent again when only the audit row failed", () => {
    expect(view({ deleted: true, refusal: refused(500, { changed: true }) }).canSend).toBe(true);
  });

  it("can be sent again when the clean-up was refused", () => {
    expect(view({ deleted: true, refusal: refused(409, { changed: false, bills: BILLS }) }).canSend).toBe(true);
  });

  it("cannot when nothing is left to do", () => {
    expect(view({ deleted: true, refusal: refused(409) }).canSend).toBe(false);
    expect(view({ deleted: true }).canSend).toBe(false);
  });
});

describe("the other button", () => {
  it("offers to cancel only before anything was sent", () => {
    expect(view().closeText).toBe("ยกเลิก");
    expect([view({ running: true }), view({ refusal: refused(502) }), view({ deleted: true })].map((v) => v.closeText)).toEqual(["ปิด", "ปิด", "ปิด"]);
  });
});

describe("an answer that never came, or is not the route's own", () => {
  const FAILED = /ไม่สำเร็จ|ไม่เสร็จ|ไม่ได้ลบ|เชื่อมต่อไม่ได้/;
  const lost: Array<[string, unknown]> = [
    ["no connection", new ApiError("เชื่อมต่อไม่ได้", 0)],
    ["500 without JSON", new ApiError("ทำรายการไม่สำเร็จ", 500, null)],
    ["504 without JSON", new ApiError("ทำรายการไม่สำเร็จ", 504, null)],
    ["500 with somebody else's JSON", new ApiError("ทำรายการไม่สำเร็จ", 500, { error: { code: "FUNCTION_FAILED" } })],
    ["something thrown", new TypeError("x")],
  ];

  it.each(lost)("%s: the result is unknown, it may run or be done; check, then order again", (_name, error) => {
    const { text, canSend } = view({ refusal: refusalOf(error) });
    for (const part of ["ไม่ทราบผล", "อาจยังทำอยู่หรือเสร็จแล้ว", "ตรวจ", "สั่งลบอีกครั้ง"]) expect(text).toMatch(part);
    expect(text).not.toMatch(FAILED);
    expect(canSend).toBe(true);
  });

  it.each(lost)("%s, and the account is gone: does not say that it failed", (_name, error) => {
    const { text, canSend } = view({ refusal: refusalOf(error), deleted: true });
    expect(text).toMatch("บัญชีถูกลบแล้ว");
    expect(text).not.toMatch(FAILED);
    expect(canSend).toBe(true);
  });

  it("the route's own 500 and 503, and any 4xx, keep their words", () => {
    expect([500, 503, 409].map((s) => view({ refusal: refused(s, {}, "ข้อความ") }).text)).toEqual(["ข้อความ", "ข้อความ", "ข้อความ"]);
    expect(view({ refusal: refusalOf(new ApiError("คุณไม่มีสิทธิ์", 403, null)) }).text).toBe("คุณไม่มีสิทธิ์");
  });

  it.each([null, {}, "ok", { ok: "true" }, { ok: 1 }])("a 200 with %j is no success", (answer) => {
    let error: unknown = null;
    try {
      mustBeDone(answer);
    } catch (e) {
      error = e;
    }
    expect(view({ refusal: error ? refusalOf(error) : null }).text).toMatch("ไม่ทราบผล");
  });

  it("a 200 with ok: true is", () => {
    expect(() => mustBeDone({ ok: true })).not.toThrow();
  });
});

describe("a deletion whose record is missing", () => {
  const AUDIT = "ลบบัญชีแล้ว แต่บันทึกประวัติไม่สำเร็จ กรุณาสั่งลบอีกครั้งเพื่อบันทึก";
  const audit = refused(500, { changed: true, deleted: true }, AUDIT);

  it("is known from the answer, also when the page could not be read again", () => {
    expect(view({ refusal: audit })).toMatchObject({ gone: true, canSend: true, text: AUDIT });
  });

  it("warns that closing the dialog loses the chance to record it", () => {
    expect(view({ refusal: audit }).warning).toMatch(/ปิดกล่องนี้.*ไม่ถูกบันทึก/);
    expect(view({ refusal: refusalOf(null), deleted: true }).warning).toMatch(/ปิดกล่องนี้.*ไม่ถูกบันทึก/);
  });

  it("no warning where nothing is lost", () => {
    const calm = [view(), view({ refusal: refused(502) }), view({ refusal: refused(409), deleted: true })];
    expect(calm.map((v) => v.warning)).toEqual(["", "", ""]);
  });

  it("away from the page the message orders nothing that the page no longer offers", () => {
    const line = refusalLine(audit, "แอน");
    expect(line).toMatch("ลบบัญชี แอน แล้ว");
    expect(line).toMatch("ประวัติ");
    expect(line).not.toMatch("สั่งลบอีกครั้ง");
  });
});
