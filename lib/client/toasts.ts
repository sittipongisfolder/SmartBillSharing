// Which messages are on the screen. Pure; components/ui/Feedback.tsx draws them.

export type ToastKind = "ok" | "error";
/** `page`: the path it was shown on. */
export type Toast = { id: number; kind: ToastKind; text: string; page: string };

/** At most this many on screen: the oldest gives way. */
export const MAX_TOASTS = 3;

/**
 * The messages with one more. Something that worked takes away the errors of the
 * same page: the person tried again, and the old error no longer holds. The same
 * error again replaces the one that is there.
 */
export function withToast(shown: Toast[], next: Toast): Toast[] {
  const kept = shown.filter((toast) => !(toast.kind === "error" && toast.page === next.page && (next.kind === "ok" || toast.text === next.text)));
  return [...kept, next].slice(-MAX_TOASTS);
}
