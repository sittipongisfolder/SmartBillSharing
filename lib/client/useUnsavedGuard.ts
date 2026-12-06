"use client";

import { useCallback, useEffect, useRef } from "react";
import { attachUnsavedGuard, type Guard } from "@/lib/client/unsavedGuard";

/**
 * Asks before the page is left while `dirty` is true (see unsavedGuard.ts).
 * Returns `allowLeave`, to call right before a save navigates away on purpose.
 */
export function useUnsavedGuard(dirty: boolean): () => void {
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
    if (dirty) guardRef.current?.sync();
  }, [dirty]);

  return useCallback(() => guardRef.current?.allowLeave(), []);
}
