// Small checks on values that arrive from outside, shared by the API routes.

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/** A 24-character hex id. Mongoose also accepts other shapes; a URL must not. */
export function isObjectIdString(value: unknown): value is string {
  return typeof value === "string" && OBJECT_ID.test(value);
}

/** MongoDB's answer when a unique index already holds the value. */
export function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000;
}

/** Text typed by a user, for use inside a MongoDB `$regex`. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ----- passwords: one rule for register, reset and change -----

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_RULE_TEXT = "รหัสผ่านต้องมีอย่างน้อย 8 ตัว และมีทั้งตัวอักษรและตัวเลข";
export const BCRYPT_COST = 12;

export function isAcceptablePassword(password: unknown): password is string {
  if (typeof password !== "string") return false;
  // bcrypt reads only the first 72 bytes; a longer password would be cut silently.
  if (password.length < PASSWORD_MIN_LENGTH || Buffer.byteLength(password, "utf8") > 72) return false;
  return /\p{L}/u.test(password) && /\d/.test(password);
}

// ----- uploaded images -----

// Vercel refuses a request body over 4.5 MB before the route runs; the pages
// shrink a larger photo before sending it.
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_TEXT = "4 MB";

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

export type ImageCheck = { ok: true } | { ok: false; message: string };

/** Type and size of an uploaded picture, before it is read into memory twice. */
export function checkImageUpload(file: { type?: string; size?: number } | null | undefined): ImageCheck {
  if (!file) return { ok: false, message: "ไม่พบไฟล์รูปภาพ" };
  const type = String(file.type ?? "").toLowerCase();
  if (!IMAGE_TYPES.has(type)) {
    return { ok: false, message: "รองรับเฉพาะไฟล์รูป JPG, PNG, WEBP หรือ HEIC" };
  }
  const size = Number(file.size ?? 0);
  if (!(size > 0)) return { ok: false, message: "ไฟล์รูปว่างเปล่า" };
  if (size > MAX_IMAGE_BYTES) {
    return { ok: false, message: `ไฟล์รูปใหญ่เกิน ${MAX_IMAGE_TEXT}` };
  }
  return { ok: true };
}

/** True when the request says its body is larger than an image may be. */
export function bodyTooLarge(contentLength: string | null | undefined): boolean {
  const n = Number(contentLength ?? "");
  // The form adds a little around the file itself.
  return Number.isFinite(n) && n > MAX_IMAGE_BYTES + 512 * 1024;
}

/**
 * A picture address the app stored itself: on Cloudinary, in this app's cloud.
 * Anything else typed into a request is dropped, so it never reaches a LINE
 * message or a page as an image.
 */
export function ownCloudinaryUrl(value: unknown, cloudName = process.env.CLOUDINARY_CLOUD_NAME): string {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw || !cloudName) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com") return "";
    return url.pathname.startsWith(`/${cloudName}/`) ? url.toString() : "";
  } catch {
    return "";
  }
}
