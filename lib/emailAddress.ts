// Which texts are an email address here. Used by the register page and its route.

/** Nothing that a mail program reads as more than the address: lists, names, comments, quotes. Nor characters nobody sees. */
const SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NOT_PLAIN = /[,;:<>()[\]"\\\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
/** Full stops of other scripts: in a domain they count as a ".". */
const OTHER_DOTS = /[\u3002\uff0e\uff61]/;
/** An empty part, as in "example.com.", or a part in its encoded form ("xn--" for ไทย): a second way to write a domain. */
const OTHER_SPELLING = /^\.|\.\.|\.$|(^|\.)xn--/i;

/**
 * Whether mail to `text` goes to exactly that address. The address stored has
 * to be the one the link was mailed to: `a,victim@example.com` would be mailed
 * to victim@example.com, and so would a domain in full-width letters. And one
 * mailbox has one text, or it would count as two addresses.
 */
export function isEmailAddress(text: string): boolean {
  if (!SHAPE.test(text) || NOT_PLAIN.test(text)) return false;
  const domain = text.slice(text.indexOf("@") + 1);
  return !OTHER_DOTS.test(domain) && !OTHER_SPELLING.test(domain) && domain === domain.normalize("NFKC");
}
