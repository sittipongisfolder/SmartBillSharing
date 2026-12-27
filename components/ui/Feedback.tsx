"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { CheckCircleIcon, ExclamationTriangleIcon, XMarkIcon } from "@heroicons/react/24/solid";
import { Sheet } from "@/components/ui/Sheet";
import { ASK_EVENT, NOTIFY_EVENT, type AskDetail, type NotifyDetail } from "@/lib/client/notify";
import { createQuestionSlot } from "@/lib/client/questionSlot";
import { withToast, type Toast, type ToastKind } from "@/lib/client/toasts";

// Messages and questions that belong to the page, not to the browser: a toast
// that does not stop the person, and a question they answer inside the app.
// (The browser's own alert() and confirm() freeze the page and cannot be styled
// or read out properly.)

type ConfirmOptions = {
  title: string;
  body?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  /** The confirm button is the dangerous one (a deletion). */
  danger?: boolean;
};

type FeedbackApi = {
  toast: { ok: (text: string) => void; error: (text: string) => void };
  confirm: (options: ConfirmOptions) => Promise<boolean>;
};

const FeedbackContext = createContext<FeedbackApi | null>(null);

export function useFeedback(): FeedbackApi {
  const ctx = useContext(FeedbackContext);
  if (!ctx) throw new Error("useFeedback must be used inside <FeedbackProvider>");
  return ctx;
}

const TOAST_MS = 4500;

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [question, setQuestion] = useState<ConfirmOptions | null>(null);
  // The open question's answer and the page that asked it (lib/client/questionSlot.ts).
  const [slot] = useState(createQuestionSlot);
  const pathname = usePathname();
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const push = useCallback(
    (kind: ToastKind, text: string) => {
      const id = nextId.current++;
      // Good news goes away by itself; an error stays until the person closes it
      // or the page's next action works, so it is not missed.
      const page = window.location.pathname;
      setToasts((prev) => withToast(prev, { id, kind, text, page }));
      if (kind === "ok") {
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), TOAST_MS),
        );
      }
    },
    [dismiss],
  );

  // Every question is stamped with the URL path it was asked on. The address bar
  // is read (not usePathname) because a question the next page asks while
  // mounting runs before this provider's route effect; the router has already
  // written the new URL by then, so that question is stamped with the new page
  // and kept.
  const openQuestion = useCallback(
    (options: ConfirmOptions, resolve: (answer: boolean) => void) => {
      slot.open(resolve, window.location.pathname);
      setQuestion(options);
    },
    [slot],
  );

  // Leaving the page (Back, a link) while a question is open answers it "no"
  // and closes it, so it never sits over the next page and the old page's
  // action (a delete) never runs from there. A change of the query string
  // alone is the same page and keeps it.
  useEffect(() => {
    if (slot.routeChanged(window.location.pathname)) setQuestion(null);
  }, [pathname, slot]);

  // Messages and questions sent from outside React (lib/client/notify.ts).
  useEffect(() => {
    const onNotify = (e: Event) => {
      const { text, kind } = (e as CustomEvent<NotifyDetail>).detail;
      push(kind, text);
    };
    const onAsk = (e: Event) => {
      const { title, confirmText, danger, resolve } = (e as CustomEvent<AskDetail>).detail;
      openQuestion({ title, confirmText, danger }, resolve);
    };
    window.addEventListener(NOTIFY_EVENT, onNotify);
    window.addEventListener(ASK_EVENT, onAsk);
    return () => {
      window.removeEventListener(NOTIFY_EVENT, onNotify);
      window.removeEventListener(ASK_EVENT, onAsk);
    };
  }, [push, openQuestion]);

  useEffect(() => {
    const all = timers.current;
    return () => {
      all.forEach((timer) => clearTimeout(timer));
      all.clear();
    };
  }, []);

  const answer = useCallback((value: boolean) => {
    slot.answer(value);
    setQuestion(null);
  }, [slot]);

  const api = useMemo<FeedbackApi>(
    () => ({
      toast: {
        ok: (text) => push("ok", text),
        error: (text) => push("error", text),
      },
      confirm: (options) =>
        // A second question while one is open: the first counts as "no".
        new Promise<boolean>((resolve) => openQuestion(options, resolve)),
    }),
    [push, openQuestion],
  );

  return (
    <FeedbackContext.Provider value={api}>
      {children}

      <div
        className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-[70] flex flex-col items-center gap-2 px-4 md:bottom-6"
        aria-live="polite"
        role="status"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex w-full max-w-md animate-sheet-up items-start gap-3 rounded-xl px-4 py-3 text-[0.9375rem] text-white shadow-lg ${
              t.kind === "ok" ? "bg-ink" : "bg-owe"
            }`}
          >
            {t.kind === "ok" ? (
              <CheckCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#7fe0b8]" aria-hidden="true" />
            ) : (
              <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            )}
            <p className="min-w-0 flex-1 break-words">{t.text}</p>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              className="-m-1 grid h-8 w-8 shrink-0 place-items-center rounded-md text-white/80 hover:text-white"
              aria-label="ปิดข้อความ"
            >
              <XMarkIcon className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>

      <Sheet open={question !== null} onClose={() => answer(false)} title={question?.title ?? ""} size="sm">
        {question?.body ? <div className="text-ink-soft">{question.body}</div> : null}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className="btn btn-quiet" onClick={() => answer(false)}>
            {question?.cancelText ?? "ยกเลิก"}
          </button>
          <button
            type="button"
            className={`btn ${question?.danger ? "btn-danger" : "btn-primary"}`}
            onClick={() => answer(true)}
          >
            {question?.confirmText ?? "ยืนยัน"}
          </button>
        </div>
      </Sheet>
    </FeedbackContext.Provider>
  );
}
