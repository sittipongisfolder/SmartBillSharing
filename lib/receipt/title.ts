// The shop's name, from the top of the receipt. Pure.
import { cleanSpaces, compactForCompare } from "./amounts";

export function cleanTitleCandidate(line: string) {
  return cleanSpaces(
    line
      .replace(/^[|:;,\-._~"'`]+/, "")
      .replace(/[|:;,\-._~"'`]+$/, "")
      .replace(/\s+(?:TAKE\s*AWAY|DINE\s*IN)\s*$/i, "")
      .replace(/\s+BY\s+.+$/i, "")
      .trim(),
  );
}

export function isBadTitleCandidate(line: string) {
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
    "GRABFOOD",
    "LINE MAN",
    "LINEMAN",
    "FOODPANDA",
    "SHOPEEFOOD",
    "คำสั่งซื้อ",
    "ออเดอร์",
    "ค่าส่ง",
    "ค่าจัดส่ง",
    "จัดส่ง",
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

export function scoreTitleCandidate(line: string) {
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

export function extractMerchantCandidates(text: string) {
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

export function sanitizeTitle(title: unknown, rawText: string) {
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
