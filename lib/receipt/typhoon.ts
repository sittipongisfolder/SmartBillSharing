// The two calls to Typhoon: the picture to text, and the text to items.
import { htmlToText } from "@/lib/htmlToText";
import { httpFailure, recordServiceResult, thrownFailure } from "@/lib/serviceHealth";
import { cleanSpaces, isRecord, positiveNumberOrNull, type ReceiptItem } from "./amounts";
import { normalizeStructuredItems } from "./items";
import { normalizeRawTextForParsing } from "./text";

export type TyphoonTextPart = { type: "text"; text: string };
export type TyphoonImagePart = { type: "image_url"; image_url: { url: string } };
export type TyphoonUserContent = Array<TyphoonTextPart | TyphoonImagePart>;
export type TyphoonMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: TyphoonUserContent };

export type TyphoonResponse = {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string; type?: string; code?: string };
  message?: string;
};

// The create pages give up after 90 s, so the whole scan has one deadline below
// it. Typhoon's time for the same 18-row receipt varies a lot: the OCR call took
// 5.5 to 7.4 s on most runs and 24 s, over 30 s and 77 s on others (2026-12-07).
// The text model gets what the OCR left, and is skipped when too little is left:
// the OCR table's rows are then the answer.
export const SCAN_DEADLINE_MS = 80_000;
export const OCR_TIMEOUT_MS = 70_000;
export const TEXT_PARSE_TIMEOUT_MS = 50_000;
export const TEXT_PARSE_MIN_MS = 10_000;

// Typhoon OCR 1.5 (model "typhoon-ocr") works only with its own prompt, sent as the
// one user message before the image, with no system message; any other prompt gives
// a one-line word list. Copied from the provider's package (typhoon_ocr 0.4.1,
// ocr_utils.py, PROMPTS_SYS["v1.5"] with figure_language "Thai"), with its sampling.
export const TYPHOON_OCR_PROMPT = `Extract all text from the image.


Instructions:
- Only return the clean Markdown.
- Do not include any explanation or extra text.
- You must include all information on the page.


Formatting Rules:
- Tables: Render tables using <table>...</table> in clean HTML format.
- Equations: Render equations using LaTeX syntax with inline ($...$) and block ($$...$$).
- Images/Charts/Diagrams: Wrap any clearly defined visual areas (e.g. charts, diagrams, pictures) in:


<figure>
Describe the image's main elements (people, objects, text), note any contextual clues (place, event, culture), mention visible text and its meaning, provide deeper analysis when relevant (especially for financial charts, graphs, or documents), comment on style or architecture if relevant, then give a concise overall summary. Describe in Thai.
</figure>


- Page Numbers: Wrap page numbers in <page_number>...</page_number> (e.g., <page_number>14</page_number>).
- Checkboxes: Use ☐ for unchecked and ☑ for checked boxes.
    `;
export const TYPHOON_OCR_SAMPLING = { temperature: 0.1, top_p: 0.6, repetition_penalty: 1.1 };

export function stripCodeFences(s: string) {
  const m = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return (m?.[1] ?? s).trim();
}

export function extractJsonObject(text: string): unknown | null {
  const t = stripCodeFences(text);

  try {
    return JSON.parse(t) as unknown;
  } catch {}

  const firstObj = t.indexOf("{");
  const lastObj = t.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    const slice = t.slice(firstObj, lastObj + 1);
    try {
      return JSON.parse(slice) as unknown;
    } catch {}
  }

  const firstArr = t.indexOf("[");
  const lastArr = t.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    const slice = t.slice(firstArr, lastArr + 1);
    try {
      return JSON.parse(slice) as unknown;
    } catch {}
  }

  return null;
}

export type TyphoonStage = "ocr" | "text";
export const USUAL_LIMIT_MS: Record<TyphoonStage, number> = { ocr: OCR_TIMEOUT_MS, text: TEXT_PARSE_TIMEOUT_MS };

export async function callTyphoonChat({
  stage,
  baseUrl,
  apiKey,
  model,
  messages,
  timeoutMs = 60_000,
  maxTokens = 1800,
  sampling = { temperature: 0 },
}: {
  stage: TyphoonStage;
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: TyphoonMessage[];
  timeoutMs?: number;
  maxTokens?: number;
  sampling?: { temperature: number; top_p?: number; repetition_penalty?: number };
}) {
  const payload = {
    model,
    messages,
    ...sampling,
    max_tokens: maxTokens,
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const r = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify(payload),
      cache: "no-store",
    });

    const raw = await r.text();
    let json: TyphoonResponse | null = null;

    try {
      json = JSON.parse(raw) as TyphoonResponse;
    } catch {
      json = null;
    }

    if (!r.ok) {
      recordServiceResult("typhoon", httpFailure(r.status));
      console.error("[OCR] OpenTyphoon failed", {
        stage,
        model,
        reason: "http",
        status: r.status,
        elapsedMs: Date.now() - startedAt,
        raw: raw.slice(0, 2000),
      });

      return {
        ok: false as const,
        status: r.status,
        error:
          json?.error?.message ||
          json?.message ||
          raw ||
          `OpenTyphoon error (${r.status})`,
        detail: json ?? raw,
        content: "",
      };
    }

    const answer = json?.choices?.[0]?.message?.content;
    // No text is an unreadable receipt, not a sign of how the service is.
    if (typeof answer === "string" && answer.trim()) recordServiceResult("typhoon", { ok: true });
    const content = answer ?? raw;

    return {
      ok: true as const,
      status: 200,
      error: null,
      detail: json ?? raw,
      content,
    };
  } catch (err: unknown) {
    // Cut off early because the scan's own deadline was near: that says nothing about Typhoon.
    const cutShort = controller.signal.aborted && timeoutMs < USUAL_LIMIT_MS[stage];
    if (!cutShort) recordServiceResult("typhoon", thrownFailure(err));
    const isTimeout = err instanceof Error && err.name === "AbortError";
    // Stage, model and time only: the request and any answer carry the receipt's text.
    console.error("[OCR] OpenTyphoon failed", {
      stage,
      model,
      reason: isTimeout ? "timeout" : "network",
      elapsedMs: Date.now() - startedAt,
    });

    return {
      ok: false as const,
      status: isTimeout ? 504 : 500,
      error: isTimeout
        ? `OCR request timeout (${timeoutMs}ms)`
        : `Network error: ${err instanceof Error ? err.message : "Unknown"}`,
      detail: null,
      content: "",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function extractRawTextFromImage({
  baseUrl,
  apiKey,
  ocrModel,
  dataUrl,
  timeoutMs,
}: {
  baseUrl: string;
  apiKey: string;
  ocrModel: string;
  dataUrl: string;
  timeoutMs: number;
}) {
  const r = await callTyphoonChat({
    stage: "ocr",
    baseUrl,
    apiKey,
    model: ocrModel,
    timeoutMs,
    maxTokens: 4096,
    sampling: TYPHOON_OCR_SAMPLING,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: TYPHOON_OCR_PROMPT },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      },
    ],
  });

  if (!r.ok) return r;

  const markup = (r.content || "").trim();
  const rawText = normalizeRawTextForParsing(htmlToText(markup));

  return {
    ok: true as const,
    status: 200,
    error: null,
    detail: r.detail,
    content: rawText,
    markup,
  };
}

export async function parseBillFromRawTextWithLLM({
  baseUrl,
  apiKey,
  textModel,
  rawText,
  timeoutMs,
}: {
  baseUrl: string;
  apiKey: string;
  textModel: string;
  rawText: string;
  timeoutMs: number;
}): Promise<{
  title: string | null;
  items: ReceiptItem[];
  total: number | null;
}> {
  const system = `
You are a receipt-to-JSON parser for Thai food/drink/retail bills.

Return ONLY one line of compact JSON (no spaces or line breaks between tokens).
No markdown. No code fence. No explanation.

Schema:
{"title":string|null,"total":number|null,"items":[[name,qty,amount],...]}
Each item is an array of 3 values: name (string), qty (number), amount (number) = the money amount printed on that item row, exactly as printed (it is already qty times the unit price; do not multiply it).

Rules:
- Extract only actual purchased food/drink/product item rows.
- Include add-on options as part of the parent item name (e.g. "Signature Ichigo Cocoa (P) (Sugar 50%, Original Milk)").
- Exclude headers, receipt metadata, queue number, cashier, tax ID, VAT, service charge, subtotal, discount lines, set/promotion discount rows, payment lines, promptpay, QR, cash, change.
- Items with 0.00 price that are add-ons/modifiers should NOT be separate items — append them to their parent item name.
- Items with 0.00 price that are standalone (like complimentary items or free add-ons) CAN be included.
- title = short merchant/store/restaurant name only. Do NOT include "CO.,LTD" or "COMPANY LIMITED".
- qty must be integer >= 1.
- total = final amount to pay (Grand Total or the last total before payment info).
- Return numbers only, no commas, no currency symbols.
`.trim();

  const user = `
RAW_TEXT:
${rawText}
`.trim();

  const r = await callTyphoonChat({
    stage: "text",
    baseUrl,
    apiKey,
    model: textModel,
    timeoutMs,
    maxTokens: 1800,
    messages: [
      { role: "system", content: system },
      { role: "user", content: [{ type: "text", text: user }] },
    ],
  });

  if (!r.ok) {
    return { title: null, items: [], total: null };
  }

  const obj = extractJsonObject(r.content);
  if (!isRecord(obj)) {
    console.warn("[OCR] text model answer unreadable", { stage: "text", model: textModel, chars: r.content.length });
    return { title: null, items: [], total: null };
  }

  return {
    title: typeof obj.title === "string" ? cleanSpaces(obj.title) : null,
    items: normalizeStructuredItems(obj.items),
    total: positiveNumberOrNull(obj.total),
  };
}
