/** Words that must never reach the trail, whatever a caller puts in `meta`. */
const SECRET_KEYS = /pass(word)?|token|secret|key|code|otp/i;

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * What a caller's `meta` may keep in the trail: no key that names a secret, in
 * plain objects at any depth, and no text longer than 300 characters. Values
 * that are not plain objects (dates, ids) are kept as they are.
 */
export function scrubAuditMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!meta) return {};
  return scrubObject(meta, 0);
}

function scrubObject(obj: Record<string, unknown>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEYS.test(k)) continue;
    out[k] = scrubValue(v, depth);
  }
  return out;
}

function scrubValue(v: unknown, depth: number): unknown {
  if (typeof v === "string") return v.slice(0, 300);
  const nested = Array.isArray(v) || isPlainObject(v);
  if (!nested) return v;
  if (depth >= 3) return "[…]";
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrubValue(x, depth + 1));
  return scrubObject(v as Record<string, unknown>, depth + 1);
}

/**
 * An address someone typed at the login page that matches no account. It is
 * kept only in part: people sometimes type their password into the email field.
 * "somchai@mail.com" → "s***@mail.com"; anything that does not look like an
 * address (no @, or no dot after it) → "***".
 */
export function maskTypedEmail(typed: string): string {
  const at = typed.lastIndexOf("@");
  if (at <= 0) return "***";
  const domain = typed.slice(at + 1);
  if (!/^[^\s@]+\.[^\s@]+$/.test(domain)) return "***";
  if (/^.\*\*\*@/.test(typed)) return typed; // already masked
  return `${typed[0]}***@${domain.slice(0, 60)}`;
}

/**
 * The meta an admin is shown or exports. A failed login for an address with no
 * account is masked here too, so rows written before masking began never show
 * the full text.
 */
export function auditMetaForDisplay(action: string, meta: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const m = meta ?? {};
  if (action === "LOGIN_FAILED" && m.reason === "no account" && typeof m.email === "string") {
    return { ...m, email: maskTypedEmail(m.email) };
  }
  return m;
}
