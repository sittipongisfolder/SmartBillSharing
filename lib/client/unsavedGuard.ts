/**
 * Asks before a page with unsaved typing is left (issue #14).
 *
 * The App Router has no "route change" event to hook, so the guard listens for
 * the three ways a person leaves, each in its own way:
 *  - closing or reloading the tab: `beforeunload` (the browser shows its own
 *    fixed text there; a page cannot set it, so it cannot be Thai);
 *  - a link: a capture-phase click on `document`, which runs before Next's
 *    `<Link>` handler, so `stopPropagation` really stops the navigation;
 *  - the back button: a duplicate history entry is pushed while the form is
 *    dirty, so "back" lands on the same page and `popstate` can ask first.
 *
 * It is plain functions over a small `env`, so tests can drive it in Node
 * without a DOM.
 */

export const UNSAVED_MESSAGE = "ยังไม่ได้บันทึกการเปลี่ยนแปลง ออกจากหน้านี้หรือไม่?";

/** Whether a form's current values differ from what was saved or loaded. */
export function isDirty(saved: unknown, current: unknown): boolean {
  return JSON.stringify(saved) !== JSON.stringify(current);
}

/**
 * The create-bill pages start with the owner's own row, filled in once the
 * session loads, so "changed" means the person typed or added something
 * beyond that.
 */
export function createFormHasInput(form: {
  title: string;
  description: string;
  totalPrice: number | "";
  items: Array<{ items: string; price: number | string | "" }>;
  participantCount: number;
  hasImage: boolean;
}): boolean {
  return (
    form.title.trim() !== "" ||
    form.description.trim() !== "" ||
    (form.totalPrice !== "" && Number(form.totalPrice) !== 0) ||
    form.items.some((i) => i.items.trim() !== "" || (i.price !== "" && Number(i.price) !== 0)) ||
    form.participantCount > 1 ||
    form.hasImage
  );
}

type ClickLike = {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

type AnchorLike = { href: string; target?: string; hasDownload?: boolean };

/** True when a click would leave this page in this tab. */
export function clickLeavesPage(click: ClickLike, anchor: AnchorLike | null, currentHref: string): boolean {
  if (!anchor || click.defaultPrevented || click.button !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false; // new tab or window
  if (anchor.hasDownload) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  let to: URL;
  let from: URL;
  try {
    to = new URL(anchor.href);
    from = new URL(currentHref);
  } catch {
    return false;
  }
  if (to.protocol !== "http:" && to.protocol !== "https:") return false; // mailto:, tel:, javascript:
  // The same page with another #fragment stays on the page.
  return !(to.origin === from.origin && to.pathname === from.pathname && to.search === from.search);
}

export type GuardEnv = {
  /** Window events: beforeunload and popstate. */
  win: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Document events: click. */
  doc: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  history: { pushState(state: unknown, unused: string, url?: string): void; back(): void; state: unknown };
  href: () => string;
  confirm: (message: string) => boolean;
};

export type Guard = {
  detach(): void;
  /** Call just before a save navigates away on purpose: nothing asks after this. */
  allowLeave(): void;
  /** Call when the form turns dirty, so the back button is covered. */
  sync(): void;
};

export function attachUnsavedGuard(env: GuardEnv, isDirtyNow: () => boolean): Guard {
  let allowed = false;
  let sentinel = false;

  const active = () => !allowed && isDirtyNow();

  // Keeps one extra history entry on this page while the form has changes.
  const ensureSentinel = () => {
    if (active() && !sentinel) {
      env.history.pushState(env.history.state, "", env.href());
      sentinel = true;
    }
  };

  const onBeforeUnload = (e: Event) => {
    if (!active()) return;
    e.preventDefault();
    (e as unknown as { returnValue: string }).returnValue = ""; // older browsers need it
  };

  const onClick = (e: Event) => {
    if (!active()) return;
    const click = e as Event & ClickLike & { target: unknown };
    const target = click.target as { closest?: (sel: string) => unknown } | null;
    const a = (target?.closest?.("a[href]") ?? null) as
      | (AnchorLike & { hasAttribute?: (n: string) => boolean })
      | null;
    const anchor = a ? { href: a.href, target: a.target, hasDownload: a.hasAttribute?.("download") } : null;
    if (!clickLeavesPage(click, anchor, env.href())) return;
    if (!env.confirm(UNSAVED_MESSAGE)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onPopState = () => {
    if (!sentinel) return;
    sentinel = false; // the back button has just used it up
    if (allowed || !isDirtyNow()) {
      // Nothing to ask (saved or typed back since the spare entry was pushed):
      // the press only used up the spare entry, so step back once more, or
      // "back" would seem to do nothing.
      env.history.back();
      return;
    }
    if (env.confirm(UNSAVED_MESSAGE)) {
      allowed = true;
      env.history.back();
    } else {
      ensureSentinel();
    }
  };

  env.win.addEventListener("beforeunload", onBeforeUnload);
  env.doc.addEventListener("click", onClick, true);
  env.win.addEventListener("popstate", onPopState);
  ensureSentinel();

  return {
    detach() {
      env.win.removeEventListener("beforeunload", onBeforeUnload);
      env.doc.removeEventListener("click", onClick, true);
      env.win.removeEventListener("popstate", onPopState);
    },
    allowLeave() {
      allowed = true;
    },
    sync: ensureSentinel,
  };
}
