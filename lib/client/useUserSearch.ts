"use client";

import { useEffect, useRef, useState } from "react";

export type FoundUser = {
  _id: string;
  name: string;
  email: string;
  friendStatus: "none" | "friend" | "request-sent" | "request-received";
};

const DEBOUNCE_MS = 250;
export const MIN_SEARCH_LENGTH = 2;

/**
 * Searches accounts as the person types. Only the answer for the text in the
 * box right now is shown: an answer to an earlier, shorter text that arrives
 * late is dropped, so typing "som" then "somchai" never ends on the "som" list.
 */
export function useUserSearch(query: string) {
  const [results, setResults] = useState<FoundUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef("");

  useEffect(() => {
    const q = query.trim();
    latest.current = q;

    if (q.length < MIN_SEARCH_LENGTH) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/users?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as { users?: FoundUser[]; error?: string } | null;
        if (latest.current !== q) return;
        if (!res.ok) {
          // Only a message written for people (in Thai) is shown as it is.
          setError(
            data?.error && /[\u0E00-\u0E7F]/.test(data.error)
              ? data.error
              : res.status === 401
                ? "กรุณาเข้าสู่ระบบอีกครั้ง"
                : "ค้นหาไม่สำเร็จ",
          );
          setResults([]);
        } else {
          setError(null);
          setResults(Array.isArray(data?.users) ? data.users : []);
        }
      } catch (e) {
        if ((e as { name?: string }).name === "AbortError") return;
        if (latest.current === q) setError("ค้นหาไม่สำเร็จ กรุณาลองอีกครั้ง");
      } finally {
        if (latest.current === q) setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  /** Updates one result in place, for example after a friend request is sent. */
  const patch = (id: string, change: Partial<FoundUser>) =>
    setResults((prev) => prev.map((u) => (u._id === id ? { ...u, ...change } : u)));

  return { results, loading, error, patch };
}
