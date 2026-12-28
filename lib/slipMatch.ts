// Matching the receiver on a payment slip against the bill owner's number.
// The slip shows the receiver masked, for example "086xxx7894" (PromptPay
// phone) or "xxx-x-x3109-x" (bank account): digits are known, x is hidden.

const digitsOnly = (s: string) => (s ?? "").replace(/\D/g, "");

/** A match on fewer known digits than this says too little to accept a slip. */
const MIN_KNOWN_DIGITS = 4;

export function maskedMatch(maskedRaw: string, plainRaw: string): boolean {
  const masked = (maskedRaw ?? "").toLowerCase().replace(/[^0-9x]/g, "");
  const plain = digitsOnly(plainRaw);

  if (!masked || !plain) return false;

  // A mask of only x (or nearly) says nothing about who received the money:
  // "xxxxxxxxxx" has the right length for every phone number.
  const knownDigits = masked.replace(/x/g, "").length;
  if (knownDigits < MIN_KNOWN_DIGITS) return false;

  // Same length: every known digit must sit at its own position.
  if (masked.length === plain.length) {
    if (!masked.includes("x")) return masked === plain;
    return new RegExp("^" + masked.replace(/x/g, "\\d") + "$").test(plain);
  }

  // Different length (the slip masks a different number of digits than the
  // stored number has): the known digits must all appear, in order, with the
  // slip's first and last known digits anchored where the mask puts them.
  // A mask that starts and ends with x used to match any number here.

  const pattern = masked.replace(/x+/g, "\\d+");
  return new RegExp("^" + pattern + "$").test(plain);
}

// The receiver's name on a slip. SlipOK's documented answers hold a Thai and an
// English one, both with a whole first name and only the first letter of the
// surname, with or without a title: "นาย ธนาคาร ก", "Mr. Thanakarn K", "กสิกร ร".

/** Said of many people, so two names that share only one of these share nothing. */
const TITLES = new Set("นาย นาง นางสาว คุณ ดร นพ พญ เด็กชาย เด็กหญิง mr mrs ms miss master dr".split(" "));
const TITLE_IN_FRONT = /^(?:นางสาว|นาง|นาย|คุณ|เด็กชาย|เด็กหญิง|ดร|นพ|พญ)/;
/** A firm's name is shortened in too many ways to be judged. */
const FIRM = /บริษัท|บจก|บมจ|หจก|ห้าง|ร้าน|มูลนิธิ|สมาคม|\b(?:co|ltd|limited|company|corp|inc|plc|partnership|shop)\b/i;

type Script = "thai" | "latin";
const LETTERS: Record<Script, RegExp> = { thai: /[^\u0E00-\u0E7F]/g, latin: /[^a-z]/g };
const scriptOf = (name: string): Script | null => (/[\u0E01-\u0E2E]/.test(name) ? "thai" : /[a-z]/i.test(name) ? "latin" : null);

/** Two ways to type a letter that look the same: "ํา" for "ำ", "เเ" for "แ". */
const oneSpelling = (text: string) => text.normalize("NFC").replace(/\u0E4D([\u0E48-\u0E4B]?)\u0E32/g, "$1\u0E33").replace(/\u0E40\u0E40/g, "\u0E41");

type Word = { asWritten: string; /** Without a title written close up, "นายสมชาย". */ bare: string };

/** The words that can tell a person: no titles, no single letters, each up to where a bank hides the rest. */
function wordsOf(raw: string, script: Script): Word[] {
  return oneSpelling(raw)
    .split(/[\s.]+/)
    .map((word) => word.split(/[*•]|x{2,}/i)[0].toLowerCase().replace(LETTERS[script], ""))
    .filter((word) => word.length > 1 && !TITLES.has(word))
    .map((asWritten) => {
      // "นายิกา" and "นางนวล" only begin like a title, so the word as written is kept too.
      const bare = asWritten.replace(TITLE_IN_FRONT, "");
      return { asWritten, bare: bare.length > 1 ? bare : asWritten };
    });
}

/** How many letters must be typed, left out or changed to make one word of the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** A cut word is the same word, and one letter in four may be mistyped. */
function sameWord(a: Word, b: Word): boolean {
  const oneBeginsTheOther = [a.asWritten, a.bare].some((x) => [b.asWritten, b.bare].some((y) => x.startsWith(y) || y.startsWith(x)));
  return oneBeginsTheOther || distance(a.bare, b.bare) <= Math.floor(Math.min(a.bare.length, b.bare.length) / 4);
}

/**
 * Whether the slip names somebody else than the owner's account name (#4).
 * Refusing a real payment is the worse mistake, so only a clear difference
 * counts: names in a script both share, with no word in common. The order of
 * the words, titles and ranks do not matter, and a firm is not judged.
 */
export function namesSomebodyElse(accountName: string, slipNames: Array<string | undefined>): boolean {
  const script = scriptOf(accountName);
  if (!script || FIRM.test(accountName)) return false;
  const shown = slipNames.filter((name): name is string => !!name);
  if (shown.some((name) => FIRM.test(name))) return false;
  const own = wordsOf(accountName, script);
  const theirs = shown.filter((name) => scriptOf(name) === script).flatMap((name) => wordsOf(name, script));
  if (own.length === 0 || theirs.length === 0) return false;
  return !theirs.some((b) => own.some((a) => sameWord(a, b)));
}
