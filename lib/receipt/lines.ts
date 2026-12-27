// Item rows from an OCR answer without a table. Pure.
import { MONEY, MONEY_2DP, cleanSpaces, round2, toNumber } from "./amounts";
import { isBadItemName, isReceiptLabel } from "./labels";

/** Header and footer lines: an address, a branch, a phone number, a receipt number, a survey. */
const NO_NAME = /\b(?:tel|phone|address|soi|road|thailand|bangkok|branch|no\.|date|time|table|queue|order|staff|shop)(?:\b|(?<=\.))|สาขา|โทร|เลขที่|ชื่อพนักงาน|แบบสอบถาม|กรุณา|ออกใบกำกับ/i;

export function parseItemsFromText(text: string) {
  const lines = (text || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+/g, " ").trim())
    .filter(Boolean);

  // One line of text can hold several of the receipt's: a label right after an
  // amount starts the next one ("Water 15.00 Total 100.00").
  const cutAtNextLabel = (line: string) => {
    for (const match of line.matchAll(new RegExp(`${MONEY_2DP}\\s+(?=[^\\d\\s])`, "g"))) {
      const end = match.index + match[0].length;
      if (isReceiptLabel(line.slice(end).replace(new RegExp(`-?${MONEY}\\s*$`), ""))) return line.slice(0, end).trim();
    }
    return line;
  };
  const isLabelLine = (line: string) => {
    const words = line.replace(/^\s*\d{1,3}\s+/, "").replace(new RegExp(`\\s-?${MONEY}\\s*(?:บาท|฿|baht)?\\s*$`, "i"), "");
    // A line without an amount is never an item; an address or a phone number must not join the next one's name.
    return isReceiptLabel(words) || (!new RegExp(MONEY_2DP).test(line) && NO_NAME.test(line));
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
    if (isLabelLine(rawLine)) continue;

    const line0 = stripTailTaxCode(cutAtNextLabel(rawLine));
    if (!line0) continue;

    // Skip discount/negative-price lines
    if (new RegExp(`^\\s*-\\s*${MONEY_2DP}`).test(line0)) continue;
    if (new RegExp(`\\s-${MONEY_2DP}\\s*$`).test(line0)) continue;

    const hasMoney = new RegExp(MONEY_2DP).test(line0);
    const hasLetters = /[A-Za-z\u0E00-\u0E7F]/.test(line0);

    if (out.length === 0 && hasLetters && hasMoney) carryName = "";

    const mOpt = line0.match(/^\s*(\d{1,2})\s*x\s*(.+)$/i);
    if (mOpt && !hasMoney) {
      const optName = cleanName(mOpt[2] || "");
      if (lastIdx !== -1 && optName) {
        out[lastIdx].name = `${out[lastIdx].name} (${optName})`;
      }
      continue;
    }

    if (hasLetters && !hasMoney) {
      // Above the first item stands the shop's name: it must not join the dish.
      carryName = cleanName(carryName && out.length > 0 ? `${carryName} ${line0}` : line0);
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
