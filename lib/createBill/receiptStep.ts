// The receipt step of the create-bill form: the card's four states, why a read
// failed, and the OCR route's answer. Pure; the card and the sheet only draw it.
import { messageFrom } from "@/lib/client/api";
import type { OcrItem } from "@/lib/ocrItems";
import type { OcrRead } from "./ocrReview";

export type PickMode = "scan" | "keep";

export type ReceiptCard =
  | { phase: "empty" }
  | { phase: "reading"; fileName: string; mode: PickMode }
  /** The read came back; the person is checking it in the sheet. */
  | { phase: "review"; fileName: string }
  /** The reason stays until the person acts. */
  | { phase: "failed"; fileName: string; reason: string; mode: PickMode }
  | { phase: "done"; fileName: string; outcome: { kind: "read"; count: number } | { kind: "kept" }; photo: "saving" | "saved" | "failed" };

/** The card plus the number of the photo it is about: an answer for an earlier one is dropped. */
export type ReceiptStep = { pick: number; card: ReceiptCard };

export const initialReceiptStep: ReceiptStep = { pick: 0, card: { phase: "empty" } };

export type StepAction =
  | { type: "pick"; fileName: string; mode: PickMode }
  | { type: "readyForReview"; pick: number }
  | { type: "readFailed"; pick: number; reason: string }
  | { type: "accepted"; pick: number; count: number }
  /** Upload only finished. */
  | { type: "kept"; pick: number }
  | { type: "photoSaved"; pick: number }
  | { type: "photoFailed"; pick: number }
  /** "ไม่ใช้ข้อมูลนี้": the read is dropped with its photo. */
  | { type: "rejected" }
  /** "กรอกเอง" or "ไม่มีใบเสร็จ". */
  | { type: "manual" };

export function receiptStepReducer(state: ReceiptStep, action: StepAction): ReceiptStep {
  const { card } = state;
  switch (action.type) {
    case "pick":
      return { pick: state.pick + 1, card: { phase: "reading", fileName: action.fileName, mode: action.mode } };
    case "rejected":
    case "manual":
      // Moving the number on makes any answer still on its way a stale one.
      return { pick: state.pick + 1, card: { phase: "empty" } };
  }
  if (action.pick !== state.pick) return state;
  switch (action.type) {
    case "readyForReview":
      return card.phase === "reading" ? { ...state, card: { phase: "review", fileName: card.fileName } } : state;
    case "readFailed":
      return card.phase === "reading" ? { ...state, card: { phase: "failed", fileName: card.fileName, reason: action.reason, mode: card.mode } } : state;
    case "accepted":
      return card.phase === "review"
        ? { ...state, card: { phase: "done", fileName: card.fileName, outcome: { kind: "read", count: action.count }, photo: "saving" } }
        : state;
    case "kept":
      return card.phase === "reading" ? { ...state, card: { phase: "done", fileName: card.fileName, outcome: { kind: "kept" }, photo: "saved" } } : state;
    case "photoSaved":
      return card.phase === "done" ? { ...state, card: { ...card, photo: "saved" } } : state;
    case "photoFailed":
      return card.phase === "done" ? { ...state, card: { ...card, photo: "failed" } } : state;
  }
}

export type ReadAttempt = { kind: "response"; status: number; body: unknown } | { kind: "timeout" } | { kind: "network" };

/** The sentence the failed card shows. */
export function readFailureReason(attempt: ReadAttempt): string {
  if (attempt.kind === "timeout") return "OCR ใช้เวลานานเกินไป โปรดลองใหม่อีกครั้ง";
  if (attempt.kind === "network") return "OCR ล้มเหลว (network/server)";
  if (attempt.body === null || typeof attempt.body !== "object") return `ระบบตอบกลับไม่ถูกต้อง (HTTP ${attempt.status})`;
  // The route answers { ok: false, error }; a short English code is not for people.
  return messageFrom(attempt.body, attempt.status);
}

function toItem(raw: unknown): OcrItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { name: typeof r.name === "string" ? r.name : "", qty: num(r.qty), unit_price: num(r.unit_price), line_total: num(r.line_total) };
}

/** The OCR route's answer: the read, or the reason it cannot be used. */
export function parseReadResponse(status: number, body: unknown): { ok: true; read: OcrRead } | { ok: false; reason: string } {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const parsed = record?.parsed && typeof record.parsed === "object" ? (record.parsed as Record<string, unknown>) : null;
  const succeeded = status >= 200 && status < 300 && record?.ok === true && parsed !== null;
  if (!succeeded) {
    // A success status without a read is still a failure: give the server's text if it sent one.
    const reason = readFailureReason({ kind: "response", status: status >= 200 && status < 300 ? 502 : status, body });
    return { ok: false, reason };
  }
  const items = Array.isArray(parsed.items) ? parsed.items.map(toItem).filter((i): i is OcrItem => i !== null) : [];
  const raw = typeof parsed.raw_text === "string" ? parsed.raw_text.trim() : "";
  return {
    ok: true,
    read: {
      title: typeof parsed.title === "string" ? parsed.title : null,
      items,
      total: typeof parsed.total === "number" && Number.isFinite(parsed.total) ? parsed.total : null,
      rawText: raw,
    },
  };
}
