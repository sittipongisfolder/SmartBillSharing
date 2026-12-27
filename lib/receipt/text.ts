// The OCR text as lines the parsers can read. Pure.

export function stripMarkdownTableToPlainLines(text: string): string {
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

export function normalizeRawTextForParsing(text: string) {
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
