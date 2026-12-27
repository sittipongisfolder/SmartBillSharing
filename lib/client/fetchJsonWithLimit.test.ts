import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJsonWithLimit } from "./fetchJsonWithLimit";

/** A fetch that never answers until its signal aborts. */
function hangingFetch(): typeof fetch {
  return ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })) as typeof fetch;
}

/** Headers arrive at once; the body never does until the signal aborts. */
function stalledBodyFetch(): typeof fetch {
  return ((_url: unknown, init?: RequestInit) =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        }),
    })) as unknown as typeof fetch;
}

describe("fetchJsonWithLimit", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("returns the status and the body of an answer inside the limit", async () => {
    const f = (async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) as unknown as typeof fetch;
    await expect(fetchJsonWithLimit("/x", {}, 1000, f)).resolves.toEqual({ ok: true, status: 200, body: { ok: true } });
  });

  it("gives a null body for an answer that is not JSON", async () => {
    const f = (async () => ({ ok: false, status: 502, json: async () => { throw new Error("not json"); } })) as unknown as typeof fetch;
    await expect(fetchJsonWithLimit("/x", {}, 1000, f)).resolves.toEqual({ ok: false, status: 502, body: null });
  });

  it("rejects with an AbortError when no answer comes within the limit", async () => {
    const pending = fetchJsonWithLimit("/x", {}, 1000, hangingFetch());
    const outcome = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(1000);
    await outcome;
  });

  it("rejects with an AbortError when the body stalls after the headers came", async () => {
    const pending = fetchJsonWithLimit("/x", {}, 1000, stalledBodyFetch());
    const outcome = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(1000);
    await outcome;
  });

  it("stops when the caller's own signal aborts", async () => {
    const own = new AbortController();
    const pending = fetchJsonWithLimit("/x", { signal: own.signal }, 60_000, hangingFetch());
    const outcome = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    own.abort();
    await outcome;
  });
});
