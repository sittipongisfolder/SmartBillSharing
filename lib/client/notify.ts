"use client";

// A way to show a message or ask a question from code that is not a React
// component's render (an event handler deep in a long page). The
// FeedbackProvider listens and shows it as the app's own toast or dialog.

export const NOTIFY_EVENT = "sb:notify";
export const ASK_EVENT = "sb:ask";

export type NotifyDetail = { text: string; kind: "ok" | "error" };
export type AskDetail = {
  title: string;
  confirmText?: string;
  danger?: boolean;
  resolve: (answer: boolean) => void;
};

/**
 * A message reads as good news only when it says something worked. Words such
 * as "แล้ว" (already) are not enough: "รายการนี้จ่ายแล้ว" is a refusal.
 */
export function guessKind(text: string): "ok" | "error" {
  const soundsOk = /สำเร็จ|เรียบร้อย|คัดลอกแล้ว/.test(text);
  const soundsBad = /ไม่|ผิดพลาด|ล้มเหลว|กรุณา|ต้อง|error/i.test(text);
  return soundsOk && !soundsBad ? "ok" : "error";
}

/** In place of window.alert: does not stop the page. */
export function notify(text: unknown, kind?: "ok" | "error"): void {
  if (typeof window === "undefined") return;
  const message = String(text ?? "").trim();
  if (!message) return;
  window.dispatchEvent(
    new CustomEvent<NotifyDetail>(NOTIFY_EVENT, { detail: { text: message, kind: kind ?? guessKind(message) } }),
  );
}

/** In place of window.confirm: answered inside the app. */
export function ask(title: string, options: { confirmText?: string; danger?: boolean } = {}): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    window.dispatchEvent(new CustomEvent<AskDetail>(ASK_EVENT, { detail: { title, ...options, resolve } }));
  });
}
