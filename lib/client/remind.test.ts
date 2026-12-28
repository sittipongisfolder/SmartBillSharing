import { expect, it } from "vitest";
import { notReadySummary, remindSummary } from "@/lib/client/remind";

it("names who was reached and who was not, a line for each kind", () => {
  expect(
    remindSummary([
      { name: "Ann", outcome: "line" },
      { name: "Bob", outcome: "app" },
      { name: "Cara", outcome: "line" },
      { name: "Dan", outcome: "off" },
    ]),
  ).toEqual(["ส่งทาง LINE และในแอปแล้ว: Ann, Cara", "แจ้งในแอปแล้ว (ยังไม่ได้เชื่อม LINE): Bob", "ปิดรับการทวงไว้: Dan"]);
});

it("before a press says only who cannot be asked", () => {
  expect(
    notReadySummary([
      { userId: "1", name: "Ann", state: "ready" },
      { userId: "2", name: "Bob", state: "today" },
    ]),
  ).toEqual(["ทวงไปแล้ววันนี้: Bob"]);
});
