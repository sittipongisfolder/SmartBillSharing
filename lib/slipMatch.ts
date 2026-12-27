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
