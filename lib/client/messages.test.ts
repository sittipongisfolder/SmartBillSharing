import { describe, expect, it } from "vitest";
import { messageFrom } from "@/lib/client/api";
import { guessKind } from "@/lib/client/notify";

describe("messageFrom", () => {
  it("shows the server's message when it is written for people (in Thai)", () => {
    expect(messageFrom({ error: "บิลนี้เปิดแล้ว" }, 409)).toBe("บิลนี้เปิดแล้ว");
    expect(messageFrom({ ok: false, message: "รหัสผ่านเดิมไม่ถูกต้อง" }, 400)).toBe("รหัสผ่านเดิมไม่ถูกต้อง");
  });

  it("falls back by status for an English code or no body", () => {
    expect(messageFrom({ error: "Unauthorized" }, 401)).toBe("กรุณาเข้าสู่ระบบอีกครั้ง");
    expect(messageFrom({ error: "Bill not found" }, 404)).toBe("ไม่พบข้อมูลที่ต้องการ");
    expect(messageFrom(null, 500)).toBe("ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง");
  });
});

describe("guessKind", () => {
  it("is good news only when something worked", () => {
    expect(guessKind("บันทึกสำเร็จ")).toBe("ok");
    expect(guessKind("คัดลอกแล้ว")).toBe("ok");
  });

  it("treats a refusal as an error, even when it says แล้ว", () => {
    expect(guessKind("รายการนี้จ่ายแล้ว")).toBe("error");
    expect(guessKind("ไม่สามารถส่งคำขอได้")).toBe("error");
    expect(guessKind("กรุณากรอกชื่อบิล")).toBe("error");
  });
});
