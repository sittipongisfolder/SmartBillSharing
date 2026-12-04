const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
};

// Removes every tag. One pass can leave a new tag behind (`<scr<b>ipt>` becomes
// `<script>`), so the pass repeats until the text stops changing.
function stripTags(input: string): string {
  let s = input;
  for (;;) {
    const next = s.replace(/<[^>]*>/g, "");
    if (next === s) return s;
    s = next;
  }
}

// Turns the HTML an OCR service returns into plain text for the parser. The
// result is never put on a page.
export function htmlToText(input: string): string {
  const s = input || "";
  if (!s) return s;

  const withBreaks = s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t");

  // Entities are decoded last and in one pass, so `&amp;lt;` becomes `&lt;`
  // (the text the page showed) and not `<`.
  return stripTags(withBreaks)
    .replace(/&(nbsp|amp|lt|gt);/g, (_m, name: string) => NAMED_ENTITIES[name])
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
