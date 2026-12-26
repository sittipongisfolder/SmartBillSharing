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
 * The spare entry is taken away again whenever the page is left or the form
 * turns clean (#57), or Back from the next page would show this page twice: a
 * confirmed link first steps back off it and then follows the link, a save that
 * navigates replaces it (`leave`), and a form typed back or saved in place
 * steps back off it. An in-page #fragment link also steps back off it first, so
 * the jump never buries it. While the spare entry exists, the entry under it is
 * marked `scrollRestoration = "manual"`, so stepping back onto it keeps the scroll
 * where the person is (the browser would restore the scroll of the moment the
 * spare entry was pushed); its mode is put back as soon as the tab is on it again.
 *
 * A page that writes something of itself into its address (the create form's
 * `?type=` and `?draft=`) does it through `changeAddress`: the spare entry gets
 * the new address at once, the entry under it as soon as the tab is on it.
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

/** True when a click is a jump to another #fragment of this same page. */
export function isFragmentJump(click: ClickLike, anchor: AnchorLike | null, currentHref: string): boolean {
  if (!anchor || click.defaultPrevented || click.button !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (anchor.hasDownload || (anchor.target && anchor.target !== "_self")) return false;
  try {
    const to = new URL(anchor.href);
    const from = new URL(currentHref);
    return to.origin === from.origin && to.pathname === from.pathname && to.search === from.search && to.hash !== "" && to.hash !== from.hash;
  } catch {
    return false;
  }
}

export type GuardEnv = {
  /** Window events: beforeunload and popstate. */
  win: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Document events: click. */
  doc: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  history: {
    pushState(state: unknown, unused: string, url?: string): void;
    replaceState(state: unknown, unused: string, url: string): void;
    back(): void;
    state: unknown;
    /** Belongs to the current entry; the browser reads the target entry's on a step back or forward. */
    scrollRestoration: "auto" | "manual";
  };
  href: () => string;
  confirm: (message: string) => boolean;
  /** A full-page navigation: `location.replace` when `replace`, else `location.assign`. */
  navigate: (url: string, replace: boolean) => void;
};

export type Guard = {
  detach(): void;
  /** A save that navigates away on purpose: no prompt, and no spare entry left behind. */
  leave(url: string): void;
  /**
   * A move to another page made by code (the notification bell, the
   * session-expired redirect): `push` is what opens it. Asks like a link
   * unless `ask` is false; false when the person answered "stay".
   */
  visit(url: string, push: (url: string) => void, opts?: { ask?: boolean }): boolean;
  /** This page writes a new address for itself; no history entry is added. */
  changeAddress(url: string): void;
  /** Call whenever the form turns dirty or clean, so the spare entry follows it. */
  sync(): void;
};

const attached: Guard[] = [];

export function attachUnsavedGuard(env: GuardEnv, isDirtyNow: () => boolean): Guard {
  let allowed = false;
  let sentinel = false;
  let sentinelHref = "";
  // The address of the entry under the spare one: behind `sentinelHref` after a change of address.
  let underHref = "";
  // The scroll restoration mode of the entry under the spare one, put back on return.
  let underMode: "auto" | "manual" = "auto";
  // What to do when the step back this guard asked for arrives (back() is async).
  let onOwnBack: (() => void) | null = null;
  let followingLink = false;
  // Set when the person answered "leave" to Back: keep stepping back while still on this page.
  let leavingByBack = false;
  // The page without its #fragment: every in-page jump of the form page shares it.
  const pageOf = (href: string) => href.split("#")[0];
  const formPages = new Set([pageOf(env.href())]);

  // Without the entry's own state: Next then takes the address over as its own,
  // and would otherwise write the old one back.
  const writeAddress = (url: string) => env.history.replaceState(null, "", url);

  const active = () => !allowed && isDirtyNow();

  // "same": the page itself; "route": the same path with another query (the page stays mounted).
  const staysOnPage = (url: string): "same" | "route" | "other" => {
    try {
      const to = new URL(url, env.href());
      const from = new URL(env.href());
      if (to.origin !== from.origin || to.pathname !== from.pathname) return "other";
      return to.search === from.search ? "same" : "route";
    } catch {
      return "other";
    }
  };

  // Steps back off the spare entry, then runs `then` once the browser is there.
  const dropSentinel = (then: () => void) => {
    onOwnBack = then;
    env.history.back();
  };

  // Clicks the same anchor again once the guard has stepped back off its spare entry.
  const clickAgain = (a: { click?: () => void; isConnected?: boolean; href: string }) => () => {
    if (a.click && a.isConnected !== false) {
      followingLink = true;
      try {
        a.click();
      } finally {
        followingLink = false;
      }
    } else {
      allowed = true;
      env.navigate(a.href, false);
    }
  };

  // A #fragment jump the click handler did not see (none in the app today) puts
  // an entry above the spare one; stepping back then would undo the jump instead,
  // so the spare entry is let go (it stays).
  const forgetBuriedSentinel = () => {
    if (sentinel && !onOwnBack && env.href() !== sentinelHref) sentinel = false;
  };

  // Keeps one extra history entry on this page while the form has changes.
  const ensureSentinel = () => {
    if (onOwnBack) return; // a step back is on its way; its popstate syncs again
    forgetBuriedSentinel();
    if (active() && !sentinel) {
      sentinelHref = env.href();
      underHref = sentinelHref;
      underMode = env.history.scrollRestoration;
      env.history.scrollRestoration = "manual"; // a step back onto it keeps the scroll
      env.history.pushState(env.history.state, "", sentinelHref);
      env.history.scrollRestoration = underMode;
      sentinel = true;
    } else if (!active() && sentinel && !allowed) {
      dropSentinel(ensureSentinel);
    }
  };

  const onBeforeUnload = (e: Event) => {
    if (!active()) return;
    e.preventDefault();
    (e as unknown as { returnValue: string }).returnValue = ""; // older browsers need it
  };

  const onClick = (e: Event) => {
    if (followingLink || !active()) return;
    const click = e as Event & ClickLike & { target: unknown };
    const target = click.target as { closest?: (sel: string) => unknown } | null;
    const a = (target?.closest?.("a[href]") ?? null) as
      | (AnchorLike & { hasAttribute?: (n: string) => boolean; click?: () => void; isConnected?: boolean })
      | null;
    const anchor = a ? { href: a.href, target: a.target, hasDownload: a.hasAttribute?.("download") } : null;
    if (!clickLeavesPage(click, anchor, env.href())) {
      // An in-page #fragment jump would push its entry above the spare one and
      // bury it: step back off the spare entry first, then jump; the jump's own
      // popstate puts a new spare entry on top.
      if (a && isFragmentJump(click, anchor, env.href())) {
        forgetBuriedSentinel();
        if (!sentinel || onOwnBack) return;
        e.preventDefault();
        e.stopPropagation();
        dropSentinel(clickAgain(a));
      }
      return;
    }
    if (!env.confirm(UNSAVED_MESSAGE)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (onOwnBack) {
      // A step back is still on its way (an earlier click, or the form just
      // turned clean): follow this link once it lands, instead of a second step.
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      const follow = clickAgain(a);
      onOwnBack = () => follow();
      return;
    }
    forgetBuriedSentinel();
    if (!sentinel || !a) return;
    // Leaving: step back off the spare entry first, then follow the same link,
    // so the next page replaces the spare entry instead of stacking on it.
    e.preventDefault();
    e.stopPropagation();
    dropSentinel(clickAgain(a));
  };

  const onPopState = () => {
    if (leavingByBack) {
      // Still on this page (an earlier #fragment entry of it): keep going back.
      if (formPages.has(pageOf(env.href()))) env.history.back();
      return;
    }
    // On the entry under the spare one, which still has the address from before the change.
    if (sentinel && underHref !== sentinelHref && env.href() === underHref) {
      writeAddress(sentinelHref);
      underHref = sentinelHref;
    }
    forgetBuriedSentinel();
    if (!sentinel) return ensureSentinel();
    sentinel = false; // the back button has just used it up
    env.history.scrollRestoration = underMode; // the tab is on the entry under it again
    if (onOwnBack) {
      const then = onOwnBack;
      onOwnBack = null;
      then();
      return;
    }
    if (allowed || !isDirtyNow()) {
      // Nothing to ask (saved or typed back since the spare entry was pushed):
      // the press only used up the spare entry, so step back once more, or
      // "back" would seem to do nothing.
      env.history.back();
      return;
    }
    if (env.confirm(UNSAVED_MESSAGE)) {
      allowed = true;
      leavingByBack = true;
      env.history.back();
    } else {
      ensureSentinel();
    }
  };

  env.win.addEventListener("beforeunload", onBeforeUnload);
  env.doc.addEventListener("click", onClick, true);
  env.win.addEventListener("popstate", onPopState);
  ensureSentinel();

  const guard: Guard = {
    detach() {
      const i = attached.indexOf(guard);
      if (i >= 0) attached.splice(i, 1);
      env.win.removeEventListener("beforeunload", onBeforeUnload);
      env.doc.removeEventListener("click", onClick, true);
      env.win.removeEventListener("popstate", onPopState);
    },
    leave(url) {
      allowed = true;
      forgetBuriedSentinel();
      if (!sentinel) env.navigate(url, false);
      else if (onOwnBack) onOwnBack = () => env.navigate(url, false);
      // The entry under the spare one gets its address on the way.
      else if (underHref !== sentinelHref) dropSentinel(() => env.navigate(url, false));
      else {
        sentinel = false;
        env.navigate(url, true); // the next page takes the spare entry's place
      }
    },
    changeAddress(url) {
      forgetBuriedSentinel();
      writeAddress(url);
      formPages.add(pageOf(env.href()));
      if (sentinel) sentinelHref = env.href();
    },
    sync: ensureSentinel,
    visit(url, push, opts) {
      // The same page (or the same route with another query) does not unmount
      // the form: nothing is left, so the guard stays armed and the spare entry stays.
      const stays = staysOnPage(url);
      if (stays === "same") {
        push(url);
        return true;
      }
      if (stays === "route") {
        if (active() && opts?.ask !== false && !env.confirm(UNSAVED_MESSAGE)) return false;
        push(url);
        return true;
      }
      if (active() && opts?.ask !== false && !env.confirm(UNSAVED_MESSAGE)) return false;
      allowed = true; // leaving: nothing asks again (beforeunload, a Back that lands)
      forgetBuriedSentinel();
      if (onOwnBack) onOwnBack = () => push(url);
      else if (sentinel) dropSentinel(() => push(url)); // the next page takes the spare entry's place
      else push(url);
      return true;
    },
  };
  attached.push(guard);
  return guard;
}

/**
 * Moves to `url` through whichever guard is on the page, so code that
 * navigates (the notification bell, the session-expired redirect) asks, or
 * under `ask: false` does not, exactly as a link would, and leaves no spare
 * history entry behind. `push` is the router's push. True when it went.
 */
export function navigateGuarded(url: string, push: (url: string) => void, opts?: { ask?: boolean }): boolean {
  // Each guarded page mounts one guard at a time (settings, the create pages,
  // the history edit sheet), so the most recent one is the page's.
  const guard = attached[attached.length - 1];
  if (!guard) {
    push(url);
    return true;
  }
  return guard.visit(url, push, opts);
}
