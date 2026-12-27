import { describe, expect, it } from "vitest";
import { initialReceiptStep, parseReadResponse, readFailureReason, receiptStepReducer, type ReceiptStep, type StepAction } from "./receiptStep";

function run(start: ReceiptStep, ...actions: StepAction[]): ReceiptStep {
  return actions.reduce(receiptStepReducer, start);
}

const scan = (fileName = "receipt-0412.jpg"): StepAction => ({ type: "pick", fileName, mode: "scan" });

describe("the photo of a reopened draft (#89)", () => {
  it("is a kept photo, which a newer one that is not used does not push out", () => {
    const restored = run(initialReceiptStep, { type: "restored", fileName: "รูปใบเสร็จ" });
    expect(restored.card).toEqual({ phase: "done", fileName: "รูปใบเสร็จ", outcome: { kind: "kept" }, photo: "saved" });
    expect(run(restored, scan(), { type: "rejected" }).card).toEqual(restored.card);
  });
});

describe("the receipt card's four states", () => {
  it("starts empty", () => {
    expect(initialReceiptStep.card.phase).toBe("empty");
  });

  it("reads, then waits for the person's check, then is done with the number of items", () => {
    const reading = run(initialReceiptStep, scan());
    expect(reading.card).toMatchObject({ phase: "reading", fileName: "receipt-0412.jpg" });
    const review = receiptStepReducer(reading, { type: "readyForReview", pick: reading.pick });
    expect(review.card.phase).toBe("review");
    const done = receiptStepReducer(review, { type: "accepted", pick: review.pick, count: 4 });
    expect(done.card).toMatchObject({ phase: "done", fileName: "receipt-0412.jpg", outcome: { kind: "read", count: 4 }, photo: "saving" });
  });

  it("keeps a failed read's reason until the person acts", () => {
    const failed = run(initialReceiptStep, scan(), { type: "readFailed", pick: 1, reason: "ไฟล์มีขนาดใหญ่เกินกำหนด (12 MB)" });
    expect(failed.card).toMatchObject({ phase: "failed", reason: "ไฟล์มีขนาดใหญ่เกินกำหนด (12 MB)" });
    // Nothing that arrives by itself changes it: a late photo answer, a late review, a late accept.
    const later = run(
      failed,
      { type: "photoSaved", pick: 1 },
      { type: "photoFailed", pick: 1 },
      { type: "readyForReview", pick: 1 },
      { type: "accepted", pick: 1, count: 2 },
    );
    expect(later.card).toMatchObject({ phase: "failed", reason: "ไฟล์มีขนาดใหญ่เกินกำหนด (12 MB)" });
  });

  it("'กรอกเอง' empties the card; picking again starts a new read", () => {
    const failed = run(initialReceiptStep, scan(), { type: "readFailed", pick: 1, reason: "x" });
    expect((receiptStepReducer(failed, { type: "manual" })).card.phase).toBe("empty");
    expect(receiptStepReducer(failed, scan("again.jpg")).card).toMatchObject({ phase: "reading", fileName: "again.jpg" });
  });

  it("rejecting the read empties the card", () => {
    const review = run(initialReceiptStep, scan(), { type: "readyForReview", pick: 1 });
    expect((receiptStepReducer(review, { type: "rejected" })).card.phase).toBe("empty");
  });

  it("upload only ends in the same thumbnail with its own line", () => {
    const kept = run(initialReceiptStep, { type: "pick", fileName: "p.jpg", mode: "keep" }, { type: "kept", pick: 1 });
    expect(kept.card).toMatchObject({ phase: "done", outcome: { kind: "kept" }, photo: "saved" });
  });

  it("an upload only that fails keeps its reason", () => {
    const failed = run(initialReceiptStep, { type: "pick", fileName: "p.jpg", mode: "keep" }, { type: "readFailed", pick: 1, reason: "อัปโหลดรูปบิลไม่สำเร็จ" });
    expect(failed.card).toMatchObject({ phase: "failed", reason: "อัปโหลดรูปบิลไม่สำเร็จ" });
  });

  it("tracks the photo upload that follows an accepted read", () => {
    const base = run(initialReceiptStep, scan(), { type: "readyForReview", pick: 1 }, { type: "accepted", pick: 1, count: 3 });
    expect((receiptStepReducer(base, { type: "photoSaved", pick: 1 })).card).toMatchObject({ phase: "done", photo: "saved" });
    expect((receiptStepReducer(base, { type: "photoFailed", pick: 1 })).card).toMatchObject({ phase: "done", photo: "failed" });
  });
});

describe("an answer to an earlier pick", () => {
  it("is ignored once the person picked another photo", () => {
    const first = run(initialReceiptStep, scan("first.jpg"));
    const second = receiptStepReducer(first, scan("second.jpg"));
    // the first read answers late, with a failure and then with a result
    const late = run(second, { type: "readFailed", pick: first.pick, reason: "old" }, { type: "readyForReview", pick: first.pick });
    expect(late.card).toMatchObject({ phase: "reading", fileName: "second.jpg" });
  });

  it("is ignored once the person rejected the read or chose 'กรอกเอง'", () => {
    const reading = run(initialReceiptStep, scan());
    const manual = run(reading, { type: "manual" }, { type: "readyForReview", pick: reading.pick }, { type: "readFailed", pick: reading.pick, reason: "late" });
    expect(manual.card.phase).toBe("empty");
  });
});

describe("why a read failed (what the card shows)", () => {
  it("shows the server's own Thai sentence", () => {
    for (const error of ["ไฟล์มีขนาดใหญ่เกินกำหนด (12 MB)", "รองรับเฉพาะไฟล์ JPG, JPEG, PNG และ PDF", "สแกนใบเสร็จถี่เกินไป กรุณาลองใหม่ในอีก 3 นาที"]) {
      expect(readFailureReason({ kind: "response", status: 400, body: { ok: false, error } })).toBe(error);
    }
  });

  it("does not show a short English code to a person", () => {
    expect(readFailureReason({ kind: "response", status: 500, body: { ok: false, error: "Server error" } })).toBe("ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง");
  });

  it("names the status when there is no body", () => {
    expect(readFailureReason({ kind: "response", status: 502, body: null })).toBe("ระบบตอบกลับไม่ถูกต้อง (HTTP 502)");
  });

  it("has its own sentence for a timeout and for the network", () => {
    expect(readFailureReason({ kind: "timeout" })).toBe("OCR ใช้เวลานานเกินไป โปรดลองใหม่อีกครั้ง");
    expect(readFailureReason({ kind: "network" })).toBe("OCR ล้มเหลว (network/server)");
  });
});

describe("reading the OCR route's answer", () => {
  it("returns the read: title, items, the charges a bill can hold, the printed total and raw text", () => {
    const body = {
      ok: true,
      parsed: {
        title: "ครัวคุณยาย",
        items: [{ name: "ข้าวผัด", qty: 2, unit_price: 80, line_total: 160 }],
        charges: [{ kind: "vat", name: "VAT", value: "7", unit: "percent" }, { kind: "fee", name: "x", value: "7", unit: "percent" }, null],
        total: 171.2,
        total_printed: true,
        raw_text: "  ข้าวผัด  2  80.00 ",
      },
    };
    expect(parseReadResponse(200, body)).toEqual({
      ok: true,
      read: { title: "ครัวคุณยาย", items: [{ name: "ข้าวผัด", qty: 2, unit_price: 80, line_total: 160 }], charges: [{ kind: "vat", name: "VAT", value: "7", unit: "percent" }], printedItemsTotal: null, printedTotal: 171.2, rawText: "ข้าวผัด  2  80.00" },
    });
  });

  it("copes with a read that has no items, no title and no raw text", () => {
    expect(parseReadResponse(200, { ok: true, parsed: { title: null, items: null, total: null, raw_text: null } })).toEqual({
      ok: true,
      read: { title: null, items: [], charges: [], printedItemsTotal: null, printedTotal: null, rawText: "" },
    });
  });

  it("a total that is only the items' own sum is no printed total", () => {
    const answer = parseReadResponse(200, { ok: true, parsed: { title: null, items: [], total: 160, total_printed: false } });
    expect(answer).toMatchObject({ ok: true, read: { printedTotal: null } });
  });

  it("turns a refusal into its reason", () => {
    expect(parseReadResponse(429, { ok: false, error: "สแกนใบเสร็จถี่เกินไป กรุณาลองใหม่ในอีก 3 นาที" })).toEqual({
      ok: false,
      reason: "สแกนใบเสร็จถี่เกินไป กรุณาลองใหม่ในอีก 3 นาที",
    });
    expect(parseReadResponse(500, null)).toEqual({ ok: false, reason: "ระบบตอบกลับไม่ถูกต้อง (HTTP 500)" });
  });

  it("treats a success status with ok:false, or no parsed block, as a failure", () => {
    expect(parseReadResponse(200, { ok: false, error: "OCR ไม่สามารถอ่านข้อความจากไฟล์นี้ได้" })).toEqual({ ok: false, reason: "OCR ไม่สามารถอ่านข้อความจากไฟล์นี้ได้" });
    expect(parseReadResponse(200, { ok: true })).toMatchObject({ ok: false });
  });
});

// Issue #69: whatever happens to the newer pick, the card tells the truth about
// the photo the bill will be saved with.
describe("a photo picked after one the bill already holds (#69)", () => {
  const holdingA = () => run(initialReceiptStep, { type: "pick", fileName: "photo-A.png", mode: "keep" }, { type: "kept", pick: 1 });
  const scanB = () => receiptStepReducer(holdingA(), scan("photo-B.png"));

  it("a failed read of B still holds A, under A's own name, beside the reason", () => {
    const failed = receiptStepReducer(scanB(), { type: "readFailed", pick: 2, reason: "อ่านไม่ออก" });
    expect(failed.card).toMatchObject({ phase: "failed", reason: "อ่านไม่ออก" });
    expect(failed.held).toMatchObject({ fileName: "photo-A.png", photo: "saved" });
  });

  it("'กรอกเอง' after the failure, and a rejected read, go back to A's card", () => {
    const failed = receiptStepReducer(scanB(), { type: "readFailed", pick: 2, reason: "x" });
    expect(receiptStepReducer(failed, { type: "manual" }).card).toEqual(holdingA().card);
    const review = receiptStepReducer(scanB(), { type: "readyForReview", pick: 2 });
    expect(receiptStepReducer(review, { type: "rejected" }).card).toEqual(holdingA().card);
  });

  it("an accepted read of B replaces A, and a later failure falls back to B", () => {
    const b = run(scanB(), { type: "readyForReview", pick: 2 }, { type: "accepted", pick: 2, count: 3 });
    expect(b.held).toMatchObject({ fileName: "photo-B.png", outcome: { kind: "read", count: 3 } });
    const c = run(b, scan("photo-C.png"), { type: "readFailed", pick: 3, reason: "x" }, { type: "manual" });
    expect(c.card).toMatchObject({ phase: "done", fileName: "photo-B.png" });
  });

  it("A is remembered through a second failure", () => {
    const twice = run(scanB(), { type: "readFailed", pick: 2, reason: "x" }, scan("photo-C.png"), { type: "readFailed", pick: 3, reason: "y" });
    expect(twice.held).toMatchObject({ fileName: "photo-A.png" });
  });

  it("hears that A's own upload ended while B was being read, saved or not", () => {
    const aSaving = run(initialReceiptStep, scan("photo-A.png"), { type: "readyForReview", pick: 1 }, { type: "accepted", pick: 1, count: 2 }, scan("photo-B.png"));
    expect(aSaving.card).toMatchObject({ phase: "reading", fileName: "photo-B.png" });
    const saved = run(aSaving, { type: "photoSaved", pick: 1 });
    expect(saved.held).toMatchObject({ fileName: "photo-A.png", photo: "saved" });
    expect(saved.card).toMatchObject({ phase: "reading", fileName: "photo-B.png" });
    expect(run(aSaving, { type: "photoFailed", pick: 1 }, { type: "rejected" }).card).toMatchObject({ phase: "done", photo: "failed" });
  });

  it("the card itself still hears its upload after falling back to it", () => {
    const back = run(initialReceiptStep, scan("photo-A.png"), { type: "readyForReview", pick: 1 }, { type: "accepted", pick: 1, count: 2 }, scan("photo-B.png"), { type: "rejected" });
    expect(back.card).toMatchObject({ phase: "done", fileName: "photo-A.png", photo: "saving" });
    expect(receiptStepReducer(back, { type: "photoSaved", pick: 1 }).card).toMatchObject({ phase: "done", photo: "saved" });
  });
});
