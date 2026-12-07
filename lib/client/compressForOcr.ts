"use client";

/**
 * The photo as the receipt reader and the upload take it: at most 1600 px wide,
 * JPEG at quality 0.85 (what the three old create pages did). A browser that
 * cannot redraw it sends the original and the server says why it is refused.
 */
export async function compressForOcr(file: File, maxW = 1600, quality = 0.85): Promise<File> {
  try {
    const img = await createImageBitmap(file);
    const scale = Math.min(1, maxW / img.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}
