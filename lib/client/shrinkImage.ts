"use client";

/** What the server takes (lib/validation.ts MAX_IMAGE_BYTES). */
const LIMIT_BYTES = 4 * 1024 * 1024;

/**
 * A photo small enough to upload. A file within the limit is sent as it is, so
 * a slip's QR code stays sharp. A larger photo is redrawn at most 2000 px wide
 * as a JPEG; if the browser cannot read it (some HEIC photos), the original is
 * returned and the server's size check explains the refusal.
 */
export async function shrinkImage(file: File): Promise<File> {
  if (file.size <= LIMIT_BYTES) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.8, 0.7]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= LIMIT_BYTES) {
        return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
      }
    }
  } catch {
    // Not readable here: send it and let the server say why it is refused.
  }
  return file;
}
