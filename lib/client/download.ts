// A download that can fail in words. A plain link would save the server's
// refusal as the file, or show it as a page of JSON.

import { ApiError, OFFLINE, messageFrom } from "@/lib/client/api";

/** The whole file and the server's name for it, or an ApiError with a text to show. */
export async function fetchFile(url: string): Promise<{ name: string; blob: Blob }> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    const name = /^attachment;.*filename="([^"]+)"/i.exec(response.headers.get("content-disposition") ?? "")?.[1];
    if (response.ok && name) return { name, blob: await response.blob() };
    const body: unknown = await response.json().catch(() => null);
    throw new ApiError(messageFrom(body, response.status), response.status, body);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(OFFLINE, 0);
  }
}

/** Hands a file to the browser's own download. */
export function saveFile({ name, blob }: { name: string; blob: Blob }) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Not at once: the browser may still be reading a large file.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
