import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReceiptCard } from "@/components/createBill/ReceiptCard";
import type { DoneCard, ReceiptCard as Card } from "@/lib/createBill/receiptStep";

// Issue #69: after a failed read the card shows the photo that will be saved,
// with that photo's file name.
const FAILED: Card = { phase: "failed", fileName: "photo-B.png", reason: "อ่านไม่ออก", mode: "scan" };
const A: DoneCard = { phase: "done", fileName: "photo-A.png", outcome: { kind: "kept" }, photo: "saved" };
const show = (held: DoneCard | null) =>
  renderToStaticMarkup(createElement(ReceiptCard, { card: FAILED, held, photoUrl: held ? "blob:photo-a" : "", onChoose: () => {}, onManual: () => {}, onView: () => {} }));

describe("the failed card", () => {
  it("shows the earlier photo the bill keeps, by its own name, and never the failed one's", () => {
    const html = show(A);
    expect(html).toContain("อ่านไม่ออก");
    expect(html).toContain("photo-A.png");
    expect(html).toContain('src="blob:photo-a"');
    expect(html).not.toContain("photo-B.png");
  });

  it("shows no photo when the bill holds none", () => {
    const html = show(null);
    expect(html).toContain("อ่านไม่ออก");
    expect(html).not.toMatch(/photo-[AB]\.png|<img/);
  });

  // The earlier photo's own upload may still be running, or have failed, when the newer read fails.
  it.each([
    ["saved", "บิลนี้ยังเก็บรูปเดิมนี้ไว้"],
    ["saving", "กำลังเก็บรูปเดิมนี้ไว้กับบิล"],
    ["failed", "ยังเก็บรูปเดิมนี้ไว้กับบิลไม่ได้"],
  ] as const)("says what is true of an earlier photo that is %s", (photo, text) => {
    const html = show({ ...A, photo });
    expect(html).toContain("photo-A.png");
    expect(html.match(/บิลนี้ยังเก็บรูปเดิมนี้ไว้|กำลังเก็บรูปเดิมนี้ไว้กับบิล|ยังเก็บรูปเดิมนี้ไว้กับบิลไม่ได้/g)).toEqual([text]);
  });
});
