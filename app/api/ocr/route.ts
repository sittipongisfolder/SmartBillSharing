import { NextResponse } from "next/server";
import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { RATE_LIMITS, consumeRateLimit, minutesText } from "@/lib/rateLimit";
import { keepLineTotal } from "@/lib/ocrItems";
import { htmlToText } from "@/lib/htmlToText";
import { httpFailure, NOT_CONFIGURED, recordServiceResult, thrownFailure } from "@/lib/serviceHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type OCRNormalizedItem = {
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
};

type OCRParsedPayload = {
  title: string | null;
  items: OCRNormalizedItem[];
  total: number | null;
  raw_text: string | null;
};

type TyphoonTextPart = { type: "text"; text: string };
type TyphoonImagePart = { type: "image_url"; image_url: { url: string } };
type TyphoonUserContent = Array<TyphoonTextPart | TyphoonImagePart>;
type TyphoonMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: TyphoonUserContent };

type TyphoonResponse = {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string; type?: string; code?: string };
  message?: string;
};

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "application/pdf",
]);

const MAX_FILE_SIZE_BYTES = 12 * 1024 * 1024; // 12MB
// The create pages show this after their own "OCR ไม่สำเร็จ: " prefix.
const SCAN_FAILED = "สแกนใบเสร็จไม่สำเร็จ กรุณาลองอีกครั้ง หรือกรอกรายการเอง";
// The create pages give up after 90 s, so the whole scan has one deadline below
// it. Typhoon's time for the same 18-row receipt varies a lot: the OCR call took
// 5.5 to 7.4 s on most runs and 24 s, over 30 s and 77 s on others (2026-12-07).
// The text model gets what the OCR left, and is skipped when too little is left:
// the OCR table's rows are then the answer.
const SCAN_DEADLINE_MS = 80_000;
const OCR_TIMEOUT_MS = 70_000;
const TEXT_PARSE_TIMEOUT_MS = 50_000;
const TEXT_PARSE_MIN_MS = 10_000;

// Typhoon OCR 1.5 (model "typhoon-ocr") works only with its own prompt, sent as the
// one user message before the image, with no system message; any other prompt gives
// a one-line word list. Copied from the provider's package (typhoon_ocr 0.4.1,
// ocr_utils.py, PROMPTS_SYS["v1.5"] with figure_language "Thai"), with its sampling.
const TYPHOON_OCR_PROMPT = `Extract all text from the image.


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
const TYPHOON_OCR_SAMPLING = { temperature: 0.1, top_p: 0.6, repetition_penalty: 1.1 };

// An amount as a receipt prints it: "1,234.00", "1234.00", "120" or "80.5".
// Plain digits longer than three need decimals, so an order or phone number is
// not read as money.
const MONEY = String.raw`(?:\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d{4,}\.\d{1,2})`;
// An amount with exactly two decimals, as a receipt prints a price or a total.
const MONEY_2DP = String.raw`(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2}`;
// The sign is read so a negative summary amount ("Total Vat Included -0.06") is
// skipped rather than taken as the total. Used with matchAll only (it is global).
const SUMMARY_MONEY = new RegExp(`(-?${MONEY_2DP})`, "g");
// The amount in a table cell: the column says it is money, so plain digits of
// any length count, and a currency mark or a trailing ".-" is left out.
const AMOUNT_CELL = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/;

function stripCodeFences(s: string) {
  const m = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return (m?.[1] ?? s).trim();
}

function extractJsonObject(text: string): unknown | null {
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

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function toNumber(v: unknown, fallback = 0) {
  const n =
    typeof v === "number"
      ? v
      : Number(
          String(v ?? "")
            .replace(/,/g, "")
            .replace(/[^\d.-]/g, ""),
        );
  return Number.isFinite(n) ? n : fallback;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function cleanSpaces(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function compactForCompare(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9\u0E00-\u0E7F]/g, "");
}

function positiveNumberOrNull(v: unknown) {
  const n = toNumber(v, Number.NaN);
  return Number.isFinite(n) && n > 0 ? round2(n) : null;
}

function stripMarkdownTableToPlainLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();

      // Skip markdown table separators: | --- | --- |
      if (/^\|?[\s\-:]+(?:\|[\s\-:]+)+\|?$/.test(trimmed)) return '';

      // Detect markdown table row: | cell | cell | ... |
      if (/^\|.*\|\s*$/.test(trimmed)) {
        const cells = trimmed
          .replace(/^\|/, '')
          .replace(/\|\s*$/, '')
          .split('|')
          .map((c) => c.trim())
          .filter(Boolean);

        // Skip header-like rows (e.g. "Description", "Amount", "รายการ")
        const joined = cells.join(' ');
        if (
          /^(description|amount|รายการ|จำนวน|ราคา|items?|qty|price)/i.test(joined)
        ) {
          return '';
        }

        // Skip summary/payment rows: ITEMS, Total, KPLUS, Before VAT, etc.
        if (
          /\b(items\s*:\s*\d|total|kplus|before\s*vat|vat\s*\d|amount\s*net|subtotal)/i.test(joined)
        ) {
          return '';
        }

        // Skip rows where most cells are just numbers (payment/summary data)
        const numberCells = cells.filter((c) => /^\d[\d,.\s]*$/.test(c));
        if (cells.length >= 3 && numberCells.length >= cells.length - 1) {
          return '';
        }

        return cells.join('  ');
      }

      // Strip stray leading/trailing | from non-table lines
      let cleaned = trimmed.replace(/\*\*([^*]+)\*\*/g, '$1');
      cleaned = cleaned.replace(/^\|\s*/, '').replace(/\s*\|$/, '');

      return cleaned;
    })
    .join('\n');
}

function normalizeRawTextForParsing(text: string) {
  let s = (text || "").trim();
  if (!s) return s;

  // Convert literal "\n" (backslash + n) to actual newlines
  // OCR sometimes returns markdown tables with literal \n instead of real line breaks
  s = s.replace(/\\n/g, "\n");

  // Convert markdown tables to plain text first
  s = stripMarkdownTableToPlainLines(s);

  const nlCount = (s.match(/\n/g) || []).length;

  if (nlCount < 2) {
    s = s
      .replace(
        /\b(Sub\s*Total|Subtotal|Grand\s*Total|Total|Vatable|VAT|Service|Change|Amount\s*Net|Before\s*VAT)\b/gi,
        "\n$1",
      )
      .replace(/\b(\d{1,2})\s*x\s+/gi, "\n$1 x ")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  return s;
}

function cleanTitleCandidate(line: string) {
  return cleanSpaces(
    line
      .replace(/^[|:;,\-._~"'`]+/, "")
      .replace(/[|:;,\-._~"'`]+$/, "")
      .replace(/\s+(?:TAKE\s*AWAY|DINE\s*IN)\s*$/i, "")
      .replace(/\s+BY\s+.+$/i, "")
      .trim(),
  );
}

function isBadTitleCandidate(line: string) {
  const t = cleanTitleCandidate(line);
  if (!t) return true;

  const upper = t.toUpperCase();

  if (t.length < 3 || t.length > 48) return true;
  if (!/[A-Za-z\u0E00-\u0E7F]/.test(t)) return true;
  if (/^\(?BOX\)?\s*\d*$/i.test(t)) return true;
  if (/^\d+$/.test(t)) return true;
  if (/^\s*\d{1,2}\s*x\b/i.test(t)) return true;
  if (/\d{1,3}(?:,\d{3})*\.\d{2}/.test(t)) return true;
  if ((t.match(/\d/g) || []).length >= 5) return true;

  const badWords = [
    "RECEIPT",
    "TAX",
    "TAX ID",
    "TAX INVOICE",
    "CASHIER",
    "DATE",
    "TIME",
    "TABLE",
    "QUEUE",
    "ORDER",
    "TEL",
    "PHONE",
    "MOBILE",
    "ADDRESS",
    "ROAD",
    "SOI",
    "BANGKOK",
    "THAILAND",
    "PATHUMWAN",
    "SUBTOTAL",
    "TOTAL",
    "AMOUNT",
    "AMOUNT NET",
    "BEFORE VAT",
    "VAT",
    "SERVICE",
    "CHANGE",
    "THANK YOU",
    "ITEMS",
    "TAKE AWAY",
    "DINE IN",
    "CREDIT",
    "PROMPTPAY",
    "KPLUS",
    "QR",
    "เลขที่",
    "ใบเสร็จ",
    "ใบกำกับ",
    "วันที่",
    "เวลา",
    "ยอดรวม",
    "สุทธิ",
    "ภาษี",
    "เงินสด",
    "ทอน",
  ];

  return badWords.some((w) => upper.includes(w));
}

function scoreTitleCandidate(line: string) {
  const t = cleanTitleCandidate(line);
  if (!t || isBadTitleCandidate(t)) return -999;

  let score = 0;
  const wordCount = t.split(/\s+/).filter(Boolean).length;

  if (/^[A-Z0-9&().,'/\- ]+$/.test(t)) score += 3;
  if (!/\d/.test(t)) score += 2;
  if (t.length >= 4 && t.length <= 24) score += 3;
  if (wordCount >= 1 && wordCount <= 4) score += 3;
  if (/^[A-Z][A-Z0-9&().,'/\- ]+$/.test(t)) score += 2;

  if (/\b(CO|CO\.|LTD|LTD\.|COMPANY|BRANCH|สาขา)\b/i.test(t)) score -= 4;
  if (/\b(BY|BOX)\b/i.test(t)) score -= 3;
  if ((t.match(/[A-Za-z\u0E00-\u0E7F]/g) || []).length < 3) score -= 3;

  return score;
}

function extractMerchantCandidates(text: string) {
  const lines = (text || "")
    .split(/\r?\n/)
    .map((line) => cleanTitleCandidate(line))
    .filter(Boolean);

  const scored = lines
    .slice(0, 20)
    .map((line) => ({ line, score: scoreTitleCandidate(line) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  const unique: string[] = [];
  const seen = new Set<string>();

  for (const item of scored) {
    const key = compactForCompare(item.line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item.line);
  }

  return unique;
}

function sanitizeTitle(title: unknown, rawText: string) {
  const rawTitle = typeof title === "string"
    ? cleanSpaces(title.replace(/\*\*([^*]+)\*\*/g, '$1'))
    : "";
  const titleCandidates = extractMerchantCandidates(rawText);

  if (rawTitle) {
    const rawTitleCompact = compactForCompare(rawTitle);

    for (const candidate of titleCandidates) {
      const candidateCompact = compactForCompare(candidate);
      if (candidateCompact && rawTitleCompact.includes(candidateCompact)) {
        return candidate;
      }
    }

    const cleanedRawTitle = cleanTitleCandidate(rawTitle);
    if (!isBadTitleCandidate(cleanedRawTitle)) {
      return cleanedRawTitle;
    }
  }

  if (titleCandidates.length > 0) {
    return titleCandidates[0];
  }

  return null;
}

function isBadItemName(name: string) {
  const n = cleanSpaces(name);
  if (!n) return true;
  if (n.length < 2) return true;

  const lower = n.toLowerCase();

  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(n)) return true;
  if (/^\d{1,2}:\d{2}/.test(n)) return true;
  if (/^\d+$/.test(n)) return true;

  const badPhrases = [
    "qty",
    "price",
    "amount",
    "subtotal",
    "grand total",
    "total",
    "vat",
    "tax",
    "service",
    "change",
    "cashier",
    "receipt",
    "thank you",
    "see you",
    "date",
    "time",
    "table",
    "queue",
    "order",
    "promptpay",
    "kplus",
    "qr",
    "items",
    "edc",
    "vat included",
    "vatable",
    "powered by",
    "co.,ltd",
    "company limited",
    "tax id",
    "tax invoice",
    "staff:",
    "shop:",
    "รายการสินค้า",
    "วันที่",
    "เวลา",
    "ยอดรวม",
    "รวมทั้งสิ้น",
    "ภาษี",
    "เงินสด",
    "ทอน",
    "ทานที่ร้าน",
    "รับกลับบ้าน",
    "ค่าบริการ",
    "ทั้งหมด",
    "take away",
    "dine in",
  ];

  return badPhrases.some((w) => lower.includes(w));
}

function parseItemsFromText(text: string) {
  const lines = (text || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+/g, " ").trim())
    .filter(Boolean);

  const skipWords = [
    "total",
    "subtotal",
    "grand",
    "sum",
    "amount",
    "amount net",
    "before vat",
    "vat",
    "tax",
    "service",
    "change",
    "cash",
    "card",
    "promptpay",
    "qr",
    "receipt",
    "cashier",
    "date",
    "time",
    "tel",
    "phone",
    "address",
    "thank you",
    "see you",
    "co.,ltd",
    "co.ltd",
    "company",
    "limited",
    "soi ",
    "road,",
    "road ",
    "thailand",
    "bangkok",
    "tax id",
    "tax invoice",
    "branch",
    "สาขา",
    "kplus",
    "edc",
    "vat included",
    "vatable",
    "powered by",
    "staff:",
    "shop:",
    "no.:",
    "ทานที่ร้าน",
    "ชื่อพนักงาน",
    "เวลาเข้า",
    "เวลาที่พิมพ์",
    "แบบสอบถาม",
    "กรุณาสแกน",
    "ออกใบกำกับ",
    "รวม",
    "รวมทั้งสิ้น",
    "ยอดรวม",
    "สุทธิ",
    "ภาษี",
    "ค่าบริการ",
    "ทอน",
    "เงินสด",
    "เลขที่",
    "โทร",
    "วันที่",
    "เวลา",
    "ใบเสร็จ",
    "ใบกำกับ",
    "ทั้งหมด",
    "รายการสินค้า",
  ];

  const cutAtFirstSkipWord = (line: string) => {
    const lower = line.toLowerCase();
    let idx = -1;

    for (const w of skipWords) {
      const j = lower.indexOf(w);
      if (j !== -1) idx = idx === -1 ? j : Math.min(idx, j);
    }

    if (idx === -1) return { line, starts: false };
    return { line: line.slice(0, idx).trim(), starts: idx === 0 };
  };

  const stripTailTaxCode = (line: string) =>
    line.replace(/\s+(?:VD|V|VI|NV)\s*$/i, "").trim();

  const cleanName = (s: string) =>
    (s || "")
      .replace(/^\s*\d+[\.\)]\s*/, "")   // strip "1." or "1)"
      .replace(/^\s*\d+\s{2,}/, "")        // strip leading qty + 2+ spaces: "1   (Box)..."
      .replace(/^\s*-\s*/, "")             // strip leading dash: "- (Box)..."
      .replace(/[:\-–—]+$/g, "")
      .trim();

  const out: Array<{ name: string; price: number; qty: number; lineTotal?: number }> = [];
  let carryName = "";
  let lastIdx = -1;

  for (const rawLine of lines) {
    const cut = cutAtFirstSkipWord(rawLine);
    if (cut.starts) continue;

    const line0 = stripTailTaxCode(cut.line);
    if (!line0) continue;

    // Skip discount/negative-price lines
    if (new RegExp(`^\\s*-\\s*${MONEY_2DP}`).test(line0)) continue;
    if (new RegExp(`\\s-${MONEY_2DP}\\s*$`).test(line0)) continue;

    const hasMoney = new RegExp(MONEY_2DP).test(line0);
    const hasLetters = /[A-Za-z\u0E00-\u0E7F]/.test(line0);

    const mOpt = line0.match(/^\s*(\d{1,2})\s*x\s*(.+)$/i);
    if (mOpt && !hasMoney) {
      const optName = cleanName(mOpt[2] || "");
      if (lastIdx !== -1 && optName) {
        out[lastIdx].name = `${out[lastIdx].name} (${optName})`;
      }
      continue;
    }

    if (hasLetters && !hasMoney) {
      carryName = cleanName(carryName ? `${carryName} ${line0}` : line0);
      continue;
    }

    // ── QTY-first: "1  (Box)Thai Milk Tea  100.00". The amount is the row's
    // printed total (Typhoon OCR 1.5's table rows: "4  Water  60.00" is 15 each). ──
    const mLeadQty = line0.match(
      new RegExp(`^\\s*(\\d{1,3})\\s{1,}(.*?)\\s{1,}(-?${MONEY})\\s*$`),
    );
    if (mLeadQty && hasLetters) {
      const qty = Math.max(1, Math.floor(toNumber(mLeadQty[1], 1)));
      const raw = cleanName(`${carryName} ${mLeadQty[2] || ""}`.trim());
      carryName = "";
      const lineTotal = toNumber(mLeadQty[3], -1);

      if (raw && !isBadItemName(raw) && qty > 0 && Number.isFinite(lineTotal) && lineTotal >= 0) {
        out.push({ name: raw, qty, price: round2(lineTotal / qty), lineTotal: round2(lineTotal) });
        lastIdx = out.length - 1;
        continue;
      }
    }

    // ── Price-only line paired with carryName ──
    if (!hasLetters && hasMoney && carryName) {
      const mPriceOnly = line0.match(
        new RegExp(`^\\s*(-?${MONEY_2DP})\\s*$`),
      );
      if (mPriceOnly) {
        const name = cleanName(carryName);
        carryName = "";
        const price = toNumber(mPriceOnly[1], -1);

        if (name && !isBadItemName(name) && Number.isFinite(price) && price >= 0) {
          out.push({ name, price: round2(price), qty: 1 });
          lastIdx = out.length - 1;
        }
        continue;
      }
    }

    const mCols = line0.match(
      new RegExp(`^(.*?)(?:\\s{1,}|\\t+)(\\d{1,3})\\s+(-?${MONEY})\\s+(-?${MONEY})\\s*$`),
    );
    if (mCols) {
      const name = cleanName(`${carryName} ${mCols[1] || ""}`.trim());
      carryName = "";

      const qty = Math.max(1, Math.floor(toNumber(mCols[2], 1)));
      const unit = toNumber(mCols[3], -1);
      const lineTotal = toNumber(mCols[4], -1);
      const price =
        unit >= 0 ? unit : lineTotal >= 0 && qty > 0 ? lineTotal / qty : -1;

      if (name && qty > 0 && Number.isFinite(price) && price >= 0) {
        out.push({ name, qty, price: round2(price) });
        lastIdx = out.length - 1;
      }
      continue;
    }

    const mQtyUnit = line0.match(
      new RegExp(`^(.*?)(?:\\s{1,}|\\t+)(\\d{1,3})\\s+(-?${MONEY})\\s*$`),
    );
    if (mQtyUnit) {
      const name = cleanName(`${carryName} ${mQtyUnit[1] || ""}`.trim());
      carryName = "";

      const qty = Math.max(1, Math.floor(toNumber(mQtyUnit[2], 1)));
      const unit = toNumber(mQtyUnit[3], -1);

      if (name && qty > 0 && Number.isFinite(unit) && unit >= 0) {
        out.push({ name, qty, price: round2(unit) });
        lastIdx = out.length - 1;
      }
      continue;
    }

    const m = line0.match(
      new RegExp(`^(.*?)(?:\\s{1,}|\\s*[-:]\\s*)(-?${MONEY})\\s*(?:บาท|฿|baht)?\\s*$`, "i"),
    );
    if (!m) continue;

    const name = cleanName(`${carryName} ${m[1] || ""}`.trim());
    carryName = "";
    const price = toNumber(m[2], -1);

    if (!name || !Number.isFinite(price) || price < 0) continue;

    out.push({ name, price: round2(price), qty: 1 });
    lastIdx = out.length - 1;
  }

  return out
    .filter((it) => cleanSpaces(it.name).length <= 80)
    .map((it) => ({
      ...it,
      name: cleanSpaces(it.name).slice(0, 80),
      price: round2(it.price),
      qty: Math.max(1, Math.floor(it.qty)),
    }))
    .filter((it) => it.name);
}

// Typhoon OCR 1.5 renders a receipt's item rows as an HTML table: quantity,
// name, then the row's printed amount (a unit-price column may sit between).
// Read from that table alone, the fallback cannot take a header or a summary
// line ("Rounding 1,250.04") for an item. A row that starts with a label rather
// than a quantity ("Grand Total | 506") is a summary row: it joins the text
// outside the table, where the total is looked for. A row that starts with a
// quantity but is no item (a void "-1" row, "1 x") is left out of both, so an
// item named with "รวม" is not taken for the total.
function readOcrTable(markup: string) {
  const hasTable = /<table[\s>]/i.test(markup);
  const items: Array<{ name: string; qty: number; price: number; lineTotal: number }> = [];
  const otherRows: string[] = [];
  for (const row of markup.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = (row.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) ?? []).map((c) =>
      cleanSpaces(htmlToText(c)),
    );
    const item = itemFromTableCells(cells);
    if (item) items.push(item);
    else if (cells.length > 0 && !/^-?\d/.test(cells[0])) otherRows.push(summaryLineFromCells(cells));
  }
  const outside = htmlToText(markup.replace(/<table[\s\S]*?<\/table>/gi, "\n"));
  const summaryText = normalizeRawTextForParsing([outside, ...otherRows].join("\n"));
  return { hasTable, items, summaryText };
}

// A table cell's amount without its currency mark or a trailing ".-":
// "฿120", "120฿", "95.00 THB", "80 บาท" and "95.-" all read as the number.
function amountFromCell(text: string) {
  const bare = text
    .replace(/^(?:฿|THB)\s*/i, "")
    .replace(/\s*(?:฿|บาท|baht|THB)$/i, "")
    .replace(/\.-$/, "");
  return AMOUNT_CELL.test(bare) ? bare : null;
}

// A summary row as a line the total search reads: its amount gets two decimals,
// so "Grand Total | 506" reads like "Grand Total 506.00".
function summaryLineFromCells(cells: string[]) {
  const amount = amountFromCell(cells[cells.length - 1]);
  if (cells.length < 2 || amount == null) return cells.join("  ");
  return [...cells.slice(0, -1), toNumber(amount, 0).toFixed(2)].join("  ");
}

function itemFromTableCells(cells: string[]) {
  if (cells.length < 3) return null;
  const qtyText = cells[0];
  const amountText = amountFromCell(cells[cells.length - 1]);
  if (!/^\d{1,3}(?:\.0+)?$/.test(qtyText)) return null;
  if (amountText == null) return null;
  const qty = Number(qtyText);
  const lineTotal = toNumber(amountText, -1);
  const name = cells[1];
  if (qty < 1 || lineTotal < 0 || !name || isBadItemName(name)) return null;
  return { name, qty, price: round2(lineTotal / qty), lineTotal: round2(lineTotal) };
}

function findTotalFromText(text: string) {
  const lines = (text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const lastMoneyOnLine = (line: string) => {
    const matches = [...line.matchAll(SUMMARY_MONEY)];
    if (matches.length === 0) return null;
    return toNumber(matches[matches.length - 1][1], 0);
  };

  const priority = [
    /(grand\s*total|amount\s*net|ทั้งหมด|รวมทั้งสิ้น|ยอดสุทธิ)/i,
    /(?<!sub\s{0,3})\btotal\b/i,
    /(sub\s*total|subtotal|ยอดรวม|รวมสุทธิ|สุทธิ|รวม)/i,
  ];

  for (const re of priority) {
    for (const line of lines) {
      if (!re.test(line)) continue;
      const n = lastMoneyOnLine(line);
      if (n != null && n > 0) return round2(n);
    }
  }

  return null;
}

function normalizeStructuredItems(itemsUnknown: unknown): OCRNormalizedItem[] {
  if (!Array.isArray(itemsUnknown)) return [];

  return itemsUnknown
    .map((it: unknown) => {
      // The text model's compact row: [name, qty, the row's printed amount].
      const obj: Record<string, unknown> = Array.isArray(it)
        ? { name: it[0], qty: it[1], line_total: it[2] }
        : isRecord(it) ? it : {};

      const name = cleanSpaces(String(obj.name ?? "").trim());
      const qty = Math.max(1, Math.floor(toNumber(obj.qty, 1)));

      // A missing value stays unknown: toNumber reads undefined as "", which is 0.
      const numberOrNaN = (v: unknown) =>
        v == null || v === "" ? Number.NaN : toNumber(v, Number.NaN);
      const unitPrice = numberOrNaN(obj.unit_price ?? obj.price ?? obj.unitPrice);
      const lineTotal = numberOrNaN(obj.line_total ?? obj.lineTotal ?? obj.total);

      const safeUnitPrice =
        Number.isFinite(unitPrice) && unitPrice >= 0
          ? round2(unitPrice)
          : Number.isFinite(lineTotal) && lineTotal >= 0 && qty > 0
            ? round2(lineTotal / qty)
            : Number.NaN;

      const safeLineTotal =
        Number.isFinite(lineTotal) && lineTotal >= 0
          ? round2(lineTotal)
          : Number.isFinite(safeUnitPrice)
            ? round2(safeUnitPrice * qty)
            : Number.NaN;

      if (
        !name ||
        isBadItemName(name) ||
        !Number.isFinite(safeUnitPrice) ||
        safeUnitPrice < 0 ||
        !Number.isFinite(safeLineTotal) ||
        safeLineTotal < 0
      ) {
        return null;
      }

      return {
        name,
        qty,
        unit_price: safeUnitPrice,
        line_total: safeLineTotal,
      };
    })
    .filter((it): it is OCRNormalizedItem => it !== null);
}

function normalizeSimpleItems(
  items: Array<{ name: string; qty: number; price: number; lineTotal?: number }>,
): OCRNormalizedItem[] {
  return items
    .map((it) => {
      const name = cleanSpaces(it.name);
      const qty = Math.max(1, Math.floor(it.qty));
      const unitPrice = round2(toNumber(it.price, Number.NaN));

      if (
        !name ||
        isBadItemName(name) ||
        !Number.isFinite(unitPrice) ||
        unitPrice < 0
      ) {
        return null;
      }

      return {
        name,
        qty,
        unit_price: unitPrice,
        line_total: it.lineTotal ?? round2(unitPrice * qty),
      };
    })
    .filter((it): it is OCRNormalizedItem => it !== null);
}

function sumLineTotals(items: OCRNormalizedItem[]) {
  return round2(items.reduce((sum, item) => sum + item.line_total, 0));
}

type TyphoonStage = "ocr" | "text";
const USUAL_LIMIT_MS: Record<TyphoonStage, number> = { ocr: OCR_TIMEOUT_MS, text: TEXT_PARSE_TIMEOUT_MS };

async function callTyphoonChat({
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

async function extractRawTextFromImage({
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

async function parseBillFromRawTextWithLLM({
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
  items: OCRNormalizedItem[];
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

export async function POST(req: Request) {
  // The page's clock starts when it sends, so the deadline counts from arrival.
  const scanStartedAt = Date.now();
  const msLeft = () => SCAN_DEADLINE_MS - (Date.now() - scanStartedAt);

  try {
    // Signed-in users only: every call spends paid OCR quota.
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;

    // Refused before the body is read into memory (the form adds a little to the file).
    const declaredLength = Number(req.headers.get("content-length") ?? "");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_FILE_SIZE_BYTES + 512 * 1024) {
      return NextResponse.json(
        { ok: false, error: "ไฟล์มีขนาดใหญ่เกินกำหนด" },
        { status: 413 },
      );
    }

    const ocrUserId = sessionUser.id;
    const limit = await consumeRateLimit(`ocr:${ocrUserId}`, RATE_LIMITS.ocrPerUser);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          error: `สแกนใบเสร็จถี่เกินไป กรุณาลองใหม่ในอีก ${minutesText(limit.retryAfterSeconds)}`,
        },
        { status: 429 },
      );
    }

    const formData = await req.formData();
    const file = formData.get("file");

    if (!(file instanceof Blob)) {
      return NextResponse.json(
        { ok: false, error: "กรุณาเลือกรูปใบเสร็จ" },
        { status: 400 },
      );
    }

    const apiKey =
      process.env.OPENTYPHOON_API_KEY ||
      process.env.TYPHOON_API_KEY ||
      process.env.TYPHOON_OCR_API_KEY;

    if (!apiKey) {
      recordServiceResult("typhoon", NOT_CONFIGURED);
      console.error("[OCR] not configured: no Typhoon API key");
      return NextResponse.json(
        { ok: false, error: "ระบบสแกนใบเสร็จยังไม่พร้อมใช้งาน" },
        { status: 500 },
      );
    }

    const baseUrl =
      process.env.OPENTYPHOON_BASE_URL ||
      process.env.TYPHOON_BASE_URL ||
      "https://api.opentyphoon.ai/v1";

    const ocrModel = process.env.TYPHOON_OCR_MODEL || "typhoon-ocr";
    const textModel =
      process.env.TYPHOON_TEXT_MODEL || "typhoon-v2.5-30b-a3b-instruct";

    const mime = (file.type || "").toLowerCase();

    if (!ALLOWED_MIME_TYPES.has(mime)) {
      return NextResponse.json(
        {
          ok: false,
          error: "รองรับเฉพาะไฟล์ JPG, JPEG, PNG และ PDF เท่านั้น",
          detail: { mime: mime || "unknown" },
        },
        { status: 400 },
      );
    }

    const buf = Buffer.from(await file.arrayBuffer());

    if (!buf.length) {
      return NextResponse.json(
        { ok: false, error: "ไฟล์ว่างเปล่า" },
        { status: 400 },
      );
    }

    if (buf.length > MAX_FILE_SIZE_BYTES) {
      return NextResponse.json(
        {
          ok: false,
          error: "ไฟล์มีขนาดใหญ่เกินกำหนด",
          detail: {
            maxBytes: MAX_FILE_SIZE_BYTES,
            receivedBytes: buf.length,
          },
        },
        { status: 413 },
      );
    }

    const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;


    // 1) Typhoon OCR reads the receipt's text.
    const ocrResp = await extractRawTextFromImage({
      baseUrl,
      apiKey,
      ocrModel,
      dataUrl,
      timeoutMs: Math.min(OCR_TIMEOUT_MS, msLeft()),
    });

    if (!ocrResp.ok) {
      // callTyphoonChat has logged the failure with its stage (and the service's answer).
      return NextResponse.json(
        { ok: false, error: SCAN_FAILED },
        { status: ocrResp.status >= 400 && ocrResp.status < 600 ? ocrResp.status : 502 },
      );
    }

    const rawText = normalizeRawTextForParsing(
      htmlToText((ocrResp.content || "").trim()),
    );

    if (!rawText) {
      return NextResponse.json(
        { ok: false, error: "OCR ไม่สามารถอ่านข้อความจากไฟล์นี้ได้" },
        { status: 422 },
      );
    }

    // 2) The fallback, used when the text model fails or looks wrong. An OCR answer
    // with a table gives its items from the table's rows only (owner, 2026-12-07).
    // A word list ("**OCR Detected Words:** a, b") has no lines to read.
    const table = readOcrTable(ocrResp.markup);
    const isWordList = /(?:^|\n)[#*\s]*(?:OCR\s+)?Detected Words[*\s]*:/i.test(ocrResp.markup);
    // Rows are separate rows on the receipt: two "1 Water 15.00" rows are two orders.
    const fallbackItems = normalizeSimpleItems(
      table.hasTable ? table.items : isWordList ? [] : parseItemsFromText(rawText),
    );
    const fallbackTotal = findTotalFromText(table.hasTable ? table.summaryText : rawText);
    const fallbackTitle = sanitizeTitle(null, rawText);


    // 3) The text model reads the items and the total from the OCR text.
    const textMsLeft = msLeft();
    let llmParsed: Awaited<ReturnType<typeof parseBillFromRawTextWithLLM>>;
    if (textMsLeft < TEXT_PARSE_MIN_MS) {
      console.warn("[OCR] text model skipped", { stage: "text", model: textModel, reason: "deadline", msLeft: textMsLeft });
      llmParsed = { title: null, items: [], total: null };
    } else {
      llmParsed = await parseBillFromRawTextWithLLM({
        baseUrl,
        apiKey,
        textModel,
        rawText,
        timeoutMs: Math.min(TEXT_PARSE_TIMEOUT_MS, textMsLeft),
      });
    }

    // The model gives one row per receipt row; two equal rows are two orders.
    const llmItems = llmParsed.items;

    const llmSum = llmItems.length > 0 ? sumLineTotals(llmItems) : null;
    const fallbackSum =
      fallbackItems.length > 0 ? sumLineTotals(fallbackItems) : null;

    const expectedTotal = llmParsed.total ?? fallbackTotal ?? fallbackSum;

    const llmLooksReasonable =
      llmItems.length > 0 &&
      !llmItems.some((item) => isBadItemName(item.name)) &&
      (expectedTotal == null ||
        llmSum == null ||
        Math.abs(llmSum - expectedTotal) <= Math.max(5, expectedTotal * 0.2));

    const items = llmLooksReasonable ? llmItems : fallbackItems;

    // Nothing read is a failure the page can show, never an empty success.
    if (items.length === 0) {
      console.info("[OCR] done", { items: 0, hasTotal: false, source: "none" });
      return NextResponse.json({ ok: false, error: SCAN_FAILED }, { status: 422 });
    }

    // A total printed on the receipt, else the chosen items' own sum. The model's
    // total goes with the model's rows only.
    const computedTotal = sumLineTotals(items);
    const totalSource =
      (llmLooksReasonable ? llmParsed.total : null) ?? fallbackTotal ?? computedTotal;
    const total =
      totalSource != null && Number.isFinite(totalSource) && totalSource > 0
        ? round2(totalSource)
        : null;

    const title = sanitizeTitle(llmParsed.title ?? fallbackTitle, rawText);

    const response: OCRParsedPayload = {
      title,
      items: items.map(keepLineTotal),
      total,
      raw_text: rawText || null,
    };

    // Counts only: a receipt's text is the user's own data and stays out of the log.
    console.info("[OCR] done", {
      items: response.items.length,
      hasTotal: response.total != null,
      source: llmLooksReasonable ? "model" : "pattern",
    });

    return NextResponse.json({
      ok: true,
      parsed: response,
      raw: {
        mime,
        size: buf.length,
        ocrModel,
        textModel,
      },
    });
  } catch (e: unknown) {
    console.error("[OCR] unhandled error", e);

    return NextResponse.json(
      { ok: false, error: SCAN_FAILED },
      { status: 500 },
    );
  }
}
