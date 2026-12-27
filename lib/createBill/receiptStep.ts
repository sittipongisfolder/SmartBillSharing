// The receipt step of the create-bill form: the card's four states, why a read
// failed, and the OCR route's answer. Pure; the card and the sheet only draw it.
import { messageFrom } from "@/lib/client/api";
import { unitsOf } from "@/lib/charges";
import type { OcrItem } from "@/lib/ocrItems";
import type { OcrRead, ReadCharge } from "./ocrReview";

export type PickMode = "scan" | "keep";

export type ReceiptCard =
  | { phase: "empty" }
  | { phase: "reading"; fileName: string; mode: PickMode }
  /** The read came back; the person is checking it in the sheet. */
  | { phase: "review"; fileName: string }
  /** The reason stays until the person acts. */
  | { phase: "failed"; fileName: string; reason: string; mode: PickMode }
  | DoneCard;

export type DoneCard = {
  phase: "done";
  fileName: string;
  outcome: { kind: "read"; count: number } | { kind: "kept" };
  photo: "saving" | "saved" | "failed";
};

/**
 * The card plus the number of the newest pick: a read's answer for an earlier
 * one is dropped. `held` is the last photo that was used (its own upload may
 * still run, or have failed: see `photo`); it stays while a newer one is read,
 * and the card falls back to it when that one is not used (#69).
 */
export type ReceiptStep = { pick: number; card: ReceiptCard; held: DoneCard | null; heldPick: number };

export const initialReceiptStep: ReceiptStep = { pick: 0, card: { phase: "empty" }, held: null, heldPick: 0 };

export type StepAction =
  | { type: "pick"; fileName: string; mode: PickMode }
  | { type: "readyForReview"; pick: number }
  | { type: "readFailed"; pick: number; reason: string }
  | { type: "accepted"; pick: number; count: number }
  /** Upload only finished. */
  | { type: "kept"; pick: number }
  | { type: "photoSaved"; pick: number }
  | { type: "photoFailed"; pick: number }
  /** A draft was opened again: the photo stored with it. */
  | { type: "restored"; fileName: string }
  /** "ไม่ใช้ข้อมูลนี้": the read is dropped with its photo; the earlier photo's card comes back. */
  | { type: "rejected" }
  /** "กรอกเอง" or "ไม่มีใบเสร็จ". */
  | { type: "manual" };

/** This pick's photo is the bill's from now on. */
function hold(state: ReceiptStep, held: DoneCard): ReceiptStep {
  return { ...state, card: held, held, heldPick: state.pick };
}

export function receiptStepReducer(state: ReceiptStep, action: StepAction): ReceiptStep {
  const { card } = state;
  switch (action.type) {
    case "pick":
      return { ...state, pick: state.pick + 1, card: { phase: "reading", fileName: action.fileName, mode: action.mode } };
    case "restored":
      return hold(state, { phase: "done", fileName: action.fileName, outcome: { kind: "kept" }, photo: "saved" });
    case "rejected":
    case "manual":
      // Moving the number on makes any answer still on its way a stale one.
      return { ...state, pick: state.pick + 1, card: state.held ?? { phase: "empty" } };
    case "photoSaved":
    case "photoFailed": {
      // About the photo the bill has, which may be waiting behind a newer pick.
      if (!state.held || action.pick !== state.heldPick) return state;
      const held: DoneCard = { ...state.held, photo: action.type === "photoSaved" ? "saved" : "failed" };
      return { ...state, held, card: card.phase === "done" ? held : card };
    }
  }
  if (action.pick !== state.pick) return state;
  switch (action.type) {
    case "readyForReview":
      return card.phase === "reading" ? { ...state, card: { phase: "review", fileName: card.fileName } } : state;
    case "readFailed":
      return card.phase === "reading" ? { ...state, card: { phase: "failed", fileName: card.fileName, reason: action.reason, mode: card.mode } } : state;
    case "accepted":
      return card.phase === "review"
        ? hold(state, { phase: "done", fileName: card.fileName, outcome: { kind: "read", count: action.count }, photo: "saving" })
        : state;
    case "kept":
      return card.phase === "reading" ? hold(state, { phase: "done", fileName: card.fileName, outcome: { kind: "kept" }, photo: "saved" }) : state;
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

function toCharge(raw: unknown): ReadCharge[] {
  if (!raw || typeof raw !== "object") return [];
  const { kind, name, value, unit, printedPercent } = raw as Partial<ReadCharge>;
  if (!kind || !unit || typeof name !== "string" || typeof value !== "string" || !unitsOf(kind).includes(unit)) return [];
  return [{ kind, name, value, unit, ...(typeof printedPercent === "number" ? { printedPercent } : {}) }];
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
      charges: Array.isArray(parsed.charges) ? parsed.charges.flatMap(toCharge) : [],
      printedItemsTotal: typeof parsed.items_total === "number" && parsed.items_total > 0 ? parsed.items_total : null,
      printedTotal: parsed.total_printed === true && typeof parsed.total === "number" && parsed.total > 0 ? parsed.total : null,
      rawText: raw,
    },
  };
}
