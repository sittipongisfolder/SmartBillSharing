/**
 * A fetch that answers within a limit or rejects with an AbortError. The limit
 * covers the body as well as the headers: an answer that stalls half-way is a
 * timeout, never "an invalid response". A signal of the caller's own also
 * stops it (a new pick, a rejected read, the form closing).
 */
export async function fetchJsonWithLimit(
  url: string,
  init: RequestInit,
  limitMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limitMs);
  const own = init.signal;
  const forward = () => controller.abort();
  if (own) {
    if (own.aborted) controller.abort();
    else own.addEventListener("abort", forward, { once: true });
  }
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // A stalled body is the limit's doing, not a bad answer.
      if (controller.signal.aborted) throw Object.assign(new Error("The answer did not arrive in time"), { name: "AbortError" });
    }
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
    own?.removeEventListener("abort", forward);
  }
}
