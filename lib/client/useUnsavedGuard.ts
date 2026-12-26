"use client";

import { useCallback, useEffect, useRef } from "react";
import { attachUnsavedGuard, type Guard } from "@/lib/client/unsavedGuard";

/**
 * Asks before the page is left while `dirty` is true (see unsavedGuard.ts).
 * `leave(url)`: a save that navigates away on purpose calls it instead of
 * `location.assign`, so nothing asks and no spare history entry is left.
 * `setParam(name, value)`: writes one query parameter of this page's address
 * ("" takes it out), instead of `history.replaceState`.
 */
export function useUnsavedGuard(dirty: boolean): { leave: (url: string) => void; setParam: (name: string, value: string) => void } {
  const dirtyRef = useRef(dirty);
  const guardRef = useRef<Guard | null>(null);
  dirtyRef.current = dirty;

  useEffect(() => {
    const guard = attachUnsavedGuard(
      {
        win: window,
        doc: document,
        history: window.history,
        href: () => window.location.href,
        confirm: (m) => window.confirm(m),
        navigate: (url, replace) => (replace ? window.location.replace(url) : window.location.assign(url)),
      },
      () => dirtyRef.current,
    );
    guardRef.current = guard;
    return () => {
      guard.detach();
      guardRef.current = null;
    };
  }, []);

  useEffect(() => {
    guardRef.current?.sync(); // dirty adds the spare history entry, clean takes it away
  }, [dirty]);

  const leave = useCallback((url: string) => {
    if (guardRef.current) guardRef.current.leave(url);
    else window.location.assign(url);
  }, []);
  const setParam = useCallback((name: string, value: string) => {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value);
    else url.searchParams.delete(name);
    if (url.href !== window.location.href) guardRef.current?.changeAddress(url.href);
  }, []);
  return { leave, setParam };
}
