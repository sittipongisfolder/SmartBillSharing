import { describe, expect, it, vi } from "vitest";
import {
  attachUnsavedGuard,
  type GuardEnv,
  clickLeavesPage,
  createFormHasInput,
  isDirty,
  navigateGuarded,
  UNSAVED_MESSAGE,
} from "@/lib/client/unsavedGuard";

const plainClick = { defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
const HERE = "http://localhost:3000/open-bill/new";

describe("isDirty", () => {
  it("is false for equal values and true for any difference", () => {
    expect(isDirty({ a: "x", b: [1] }, { a: "x", b: [1] })).toBe(false);
    expect(isDirty({ a: "x" }, { a: "xy" })).toBe(true);
  });
});

describe("createFormHasInput", () => {
  const blank = {
    title: "",
    description: "",
    totalPrice: "" as number | "",
    items: [{ items: "", price: "" as number | string }],
    participantCount: 1,
    hasImage: false,
  };
  it("is false for the untouched form (only the owner's row)", () => {
    expect(createFormHasInput(blank)).toBe(false);
    expect(createFormHasInput({ ...blank, totalPrice: 0, title: "   " })).toBe(false);
  });
  it.each([
    ["a title", { title: "ข้าว" }],
    ["a note", { description: "x" }],
    ["a total", { totalPrice: 120 }],
    ["an item name", { items: [{ items: "ชา", price: "" }] }],
    ["an item price", { items: [{ items: "", price: "30" }] }],
    ["a second person", { participantCount: 2 }],
    ["a receipt image", { hasImage: true }],
  ])("is true after %s", (_n, patch) => {
    expect(createFormHasInput({ ...blank, ...patch })).toBe(true);
  });
});

describe("clickLeavesPage", () => {
  it("is true for a plain click on a link to another page", () => {
    expect(clickLeavesPage(plainClick, { href: "http://localhost:3000/history" }, HERE)).toBe(true);
    expect(clickLeavesPage(plainClick, { href: "https://example.com/" }, HERE)).toBe(true);
  });
  it("is false when the click stays or opens elsewhere", () => {
    const a = { href: "http://localhost:3000/history" };
    expect(clickLeavesPage(plainClick, null, HERE)).toBe(false);
    expect(clickLeavesPage({ ...plainClick, ctrlKey: true }, a, HERE)).toBe(false);
    expect(clickLeavesPage({ ...plainClick, button: 1 }, a, HERE)).toBe(false);
    expect(clickLeavesPage({ ...plainClick, defaultPrevented: true }, a, HERE)).toBe(false);
    expect(clickLeavesPage(plainClick, { ...a, target: "_blank" }, HERE)).toBe(false);
    expect(clickLeavesPage(plainClick, { ...a, hasDownload: true }, HERE)).toBe(false);
    expect(clickLeavesPage(plainClick, { href: HERE + "#items" }, HERE)).toBe(false);
    expect(clickLeavesPage(plainClick, { href: "mailto:a@b.c" }, HERE)).toBe(false);
  });
  it("treats another query string as another page", () => {
    expect(clickLeavesPage(plainClick, { href: HERE + "?x=1" }, HERE)).toBe(true);
  });
});

function setup(dirty: { v: boolean }, answer = { v: false }) {
  const win = new EventTarget();
  const doc = new EventTarget();
  const pushes: unknown[] = [];
  let backs = 0;
  const asked: string[] = [];
  const guard = attachUnsavedGuard(
    {
      win,
      doc,
      history: { pushState: (s) => void pushes.push(s), replaceState: () => {}, back: () => void backs++, state: null, scrollRestoration: "auto" },
      navigate: () => {},
      href: () => HERE,
      confirm: (m) => (asked.push(m), answer.v),
    },
    () => dirty.v,
  );
  const link = (href = "http://localhost:3000/history") => {
    const e = new Event("click", { cancelable: true });
    for (const [k, v] of Object.entries({
      button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
      target: { closest: () => ({ href, target: "", hasAttribute: () => false }) },
    })) Object.defineProperty(e, k, { value: v });
    doc.dispatchEvent(e);
    return { prevented: e.defaultPrevented };
  };
  const unload = () => {
    const e = new Event("beforeunload", { cancelable: true });
    win.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const back = () => win.dispatchEvent(new Event("popstate"));
  return { guard, link, unload, back, asked, pushes, backs: () => backs };
}

describe("attachUnsavedGuard", () => {
  it("lets every exit through, without asking, when nothing changed", () => {
    const t = setup({ v: false });
    expect(t.unload()).toBe(false);
    expect(t.link()).toEqual({ prevented: false });
    t.back();
    expect(t.asked).toEqual([]);
    expect(t.pushes).toEqual([]);
  });

  it("asks in Thai before a link, and a 'stay' stops the navigation", () => {
    const t = setup({ v: true }, { v: false });
    const r = t.link();
    expect(t.asked).toEqual([UNSAVED_MESSAGE]);
    expect(UNSAVED_MESSAGE).toMatch(/[฀-๿]/);
    expect(r.prevented).toBe(true);
  });

  it("a link goes through when the person agrees to leave", () => {
    const tab = browserTab("http://localhost:3000/dashboard", HERE);
    tab.attach(() => true);
    tab.answer.v = true;
    tab.clickLink("http://localhost:3000/history");
    expect(tab.url()).toBe("http://localhost:3000/history");
  });

  it("blocks closing the tab while dirty", () => {
    expect(setup({ v: true }).unload()).toBe(true);
  });

  it("covers the back button with a spare history entry, and asks on 'back'", () => {
    const dirty = { v: false };
    const answer = { v: false };
    const t = setup(dirty, answer);
    dirty.v = true;
    t.guard.sync();
    expect(t.pushes).toHaveLength(1);
    t.back();
    expect(t.asked).toEqual([UNSAVED_MESSAGE]);
    expect(t.backs()).toBe(0);
    expect(t.pushes).toHaveLength(2); // stayed: the spare entry is put back
    answer.v = true;
    t.back();
    expect(t.backs()).toBe(1); // agreed: one more step back really leaves
  });

  it("steps back again when the form turned clean after the spare entry was pushed", () => {
    const dirty = { v: false };
    const t = setup(dirty);
    dirty.v = true;
    t.guard.sync();
    dirty.v = false; // saved, or typed back to the saved value
    t.back();
    expect(t.asked).toEqual([]);
    expect(t.backs()).toBe(1); // the first press must not seem to do nothing
    t.back(); // the extra popstate from that step has no spare entry left
    expect(t.backs()).toBe(1);
  });

  it("does not ask after leave (a save that navigates on purpose)", () => {
    const t = setup({ v: true });
    t.guard.leave("http://localhost:3000/history");
    expect(t.unload()).toBe(false);
    expect(t.link().prevented).toBe(false);
    expect(t.asked).toEqual([]);
  });

  it("stops listening after detach", () => {
    const t = setup({ v: true });
    t.guard.detach();
    expect(t.unload()).toBe(false);
    expect(t.link().prevented).toBe(false);
  });
});

/**
 * A model of the browser's session history for one tab: a stack of entries and a
 * position. pushState drops the entries ahead and adds one; back() moves the
 * position later (a task, as in a browser) and fires popstate then. A link click
 * goes through `doc` first, as the guard's capture listener sees it; if nothing
 * prevented it, the router pushes the next page and the form page's guard is gone,
 * or, for a #fragment of the same page, a new entry is pushed and popstate fires at
 * once (as Chrome does). Each entry keeps the scroll it was left at and its own
 * scrollRestoration mode; a step back restores the scroll only when the target
 * entry's mode is "auto" (as Chrome does, measured on /settings).
 */
function browserTab(before: string, formPage: string) {
  const win = new EventTarget();
  const doc = new EventTarget();
  type Mode = "auto" | "manual";
  const entries: Array<{ url: string; state: unknown; scroll: number; mode: Mode }> = [
    { url: before, state: { page: before }, scroll: 0, mode: "auto" },
    { url: formPage, state: { page: formPage }, scroll: 0, mode: "auto" },
  ];
  let index = 1;
  let scrollY = 0;
  const traverseTo = (i: number) => {
    entries[index].scroll = scrollY;
    index = i;
    if (entries[index].mode === "auto") scrollY = entries[index].scroll;
    win.dispatchEvent(new Event("popstate"));
  };
  const tasks: Array<() => void> = [];
  const asked: string[] = [];
  const answer = { v: false };
  let guard: ReturnType<typeof attachUnsavedGuard> | null = null;
  const run = () => {
    while (tasks.length) tasks.shift()!();
  };
  const goTo = (url: string, replace: boolean) => {
    guard?.detach();
    guard = null;
    if (replace) entries[index] = { url, state: { page: url }, scroll: 0, mode: "auto" };
    else {
      entries[index].scroll = scrollY;
      entries.splice(index + 1);
      entries.push({ url, state: { page: url }, scroll: 0, mode: "auto" });
      index++;
    }
    scrollY = 0;
  };
  const history = {
    get state() {
      return entries[index].state;
    },
    get scrollRestoration() {
      return entries[index].mode;
    },
    set scrollRestoration(mode: Mode) {
      entries[index].mode = mode;
    },
    pushState(state: unknown, _unused: string, url?: string) {
      entries[index].scroll = scrollY;
      entries.splice(index + 1);
      entries.push({ url: url ?? entries[index].url, state, scroll: scrollY, mode: entries[index].mode });
      index++;
    },
    replaceState(_state: unknown, _unused: string, url: string) {
      entries[index].url = url;
    },
    back() {
      tasks.push(() => {
        if (index === 0) return;
        traverseTo(index - 1);
      });
    },
  };
  const env = {
    win,
    doc,
    history,
    href: () => entries[index].url,
    confirm: (m: string) => (asked.push(m), answer.v),
    navigate: goTo,
  };
  const anchor = (href: string) => {
    const a = {
      href,
      target: "",
      isConnected: true,
      hasAttribute: () => false,
      click: () => {
        const e = new Event("click", { cancelable: true });
        for (const [k, v] of Object.entries({
          button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
          target: { closest: () => a },
        })) Object.defineProperty(e, k, { value: v });
        doc.dispatchEvent(e);
        if (e.defaultPrevented) return;
        const to = new URL(href);
        const from = new URL(entries[index].url);
        if (to.hash && to.pathname === from.pathname && to.search === from.search) {
          history.pushState(null, "", href); // an in-page jump: the guard stays
          scrollY = 900; // the browser scrolls to the fragment
          win.dispatchEvent(new Event("popstate"));
        } else goTo(href, false);
      },
    };
    return a;
  };
  return {
    env,
    answer,
    asked,
    attach(isDirtyNow: () => boolean) {
      guard = attachUnsavedGuard(env satisfies GuardEnv, isDirtyNow);
      return guard;
    },
    clickLink(href: string) {
      anchor(href).click();
      run();
    },
    /** The person presses Back; returns the page the tab then shows. */
    pressBack() {
      if (index > 0) traverseTo(index - 1);
      run();
      return entries[index].url;
    },
    /** Two link clicks before the browser runs any queued step back. */
    clickTwice(first: string, second: string) {
      anchor(first).click();
      anchor(second).click();
      run();
    },
    /** Code moves to another page (the bell, the session-expired redirect): the router pushes. */
    visit(url: string, opts?: { ask?: boolean }) {
      navigateGuarded(url, (u) => goTo(u, false), opts);
      run();
    },
    /** Code moves within the same route: the router pushes, the page stays mounted (its guard stays). */
    visitStaying(url: string) {
      navigateGuarded(url, (u) => history.pushState(null, "", u));
      run();
    },
    /** The person scrolls the page. */
    scrollTo(y: number) {
      scrollY = y;
    },
    scrollY: () => scrollY,
    run,
    url: () => entries[index].url,
  };
}

describe("attachUnsavedGuard and the browser's history (#57)", () => {
  const BEFORE = "http://localhost:3000/dashboard";
  const NEXT = "http://localhost:3000/history";

  it("after a confirmed link, one Back from the next page returns to the form page, and the next to the page before", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true; // the person types
    guard.sync();
    tab.answer.v = true; // "leave"
    tab.clickLink(NEXT);
    expect(tab.asked).toEqual([UNSAVED_MESSAGE]);
    expect(tab.url()).toBe(NEXT);
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE, BEFORE]);
  });

  it("after the form turned clean again (typed back, or saved), one Back from the next page returns to the form page", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    dirty.v = false; // typed back to the saved value, or saved in place
    guard.sync();
    tab.run();
    tab.clickLink(NEXT);
    expect(tab.asked).toEqual([]);
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE, BEFORE]);
  });

  it("after a save that navigates (leave), one Back from the next page returns to the form page", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    guard.leave(NEXT + "?billId=1");
    tab.run();
    expect(tab.asked).toEqual([]);
    expect(tab.url()).toBe(NEXT + "?billId=1");
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE, BEFORE]);
  });

  it("a sheet opened and closed, with or without changes, leaves the history as it was", () => {
    const tab = browserTab(BEFORE, NEXT); // the edit sheet lives on /history
    const changed = { v: false };
    const guard = tab.attach(() => changed.v);
    changed.v = true; // opened, then a field changed
    guard.sync();
    changed.v = false; // closed (Cancel / X / Esc / backdrop, answered "leave"), or saved
    guard.sync();
    tab.run();
    expect(tab.url()).toBe(NEXT);
    tab.clickLink(BEFORE + "?from=history"); // leave /history by a link afterwards
    expect([tab.pressBack(), tab.pressBack()]).toEqual([NEXT, BEFORE]);
  });

  it("a change undone and redone before the step back lands keeps exactly one spare entry, and Back still asks", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    dirty.v = false;
    guard.sync();
    dirty.v = true; // typed again before the browser ran the step back
    guard.sync();
    dirty.v = false; // and undone again
    guard.sync();
    dirty.v = true;
    guard.sync();
    tab.run();
    expect(tab.pressBack()).toBe(HERE); // the spare entry was used up: still on the form
    expect(tab.asked).toEqual([UNSAVED_MESSAGE]);
    tab.answer.v = true;
    expect(tab.pressBack()).toBe(BEFORE);
  });

  it("an in-page #fragment link while the form has changes does not bury the spare entry: no page twice after leaving", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    tab.clickLink(HERE + "#security"); // the settings sidebar
    expect(tab.url()).toBe(HERE + "#security");
    expect(tab.asked).toEqual([]);
    tab.answer.v = true;
    tab.clickLink(NEXT); // "leave"
    expect(tab.url()).toBe(NEXT);
    expect([tab.pressBack(), tab.pressBack(), tab.pressBack()]).toEqual([HERE + "#security", HERE, BEFORE]);
  });

  it("an in-page #fragment link, then saved in place: one Back per entry, none twice", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    tab.clickLink(HERE + "#security");
    dirty.v = false; // saved
    guard.sync();
    tab.run();
    expect(tab.url()).toBe(HERE + "#security");
    tab.clickLink(NEXT);
    expect([tab.pressBack(), tab.pressBack(), tab.pressBack()]).toEqual([HERE + "#security", HERE, BEFORE]);
  });

  it("Back answered leave from a #fragment of the form page goes past the form page", () => {
    const tab = browserTab(BEFORE, HERE);
    const guard = tab.attach(() => true);
    guard.sync();
    tab.clickLink(HERE + "#security");
    expect(tab.pressBack()).toBe(HERE + "#security"); // the spare entry: asks
    tab.answer.v = true;
    expect(tab.pressBack()).toBe(BEFORE);
    expect(tab.asked).toEqual([UNSAVED_MESSAGE, UNSAVED_MESSAGE]);
  });

  it("the form turning clean keeps the scroll where the person is", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true; // typed near the top
    guard.sync();
    tab.scrollTo(300); // scrolled down to save
    dirty.v = false; // saved, or typed back
    guard.sync();
    tab.run();
    expect(tab.scrollY()).toBe(300);
    tab.clickLink(NEXT); // and Back from a later page still restores the scroll
    expect(tab.pressBack()).toBe(HERE);
    expect(tab.scrollY()).toBe(300);
  });

  it("a second confirmed link before the step back lands leaves once, with no page twice", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    tab.answer.v = true;
    tab.clickTwice(NEXT, NEXT + "?b=2");
    expect(tab.asked).toEqual([UNSAVED_MESSAGE, UNSAVED_MESSAGE]);
    expect(tab.url()).toBe(NEXT + "?b=2");
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE, BEFORE]);
  });

  it("Back asks; stay, stay again, then leave lands on the page before the form", () => {
    const tab = browserTab(BEFORE, HERE);
    const guard = tab.attach(() => true);
    guard.sync();
    expect(tab.pressBack()).toBe(HERE);
    expect(tab.pressBack()).toBe(HERE);
    tab.answer.v = true;
    expect(tab.pressBack()).toBe(BEFORE);
    expect(tab.asked).toEqual([UNSAVED_MESSAGE, UNSAVED_MESSAGE, UNSAVED_MESSAGE]);
  });

  it("a stay on a link click keeps the page and its single spare entry", () => {
    const tab = browserTab(BEFORE, HERE);
    tab.attach(() => true);
    tab.clickLink(NEXT); // answered "stay"
    expect(tab.url()).toBe(HERE);
    expect(tab.pressBack()).toBe(HERE); // Back still asks first
    expect(tab.asked).toEqual([UNSAVED_MESSAGE, UNSAVED_MESSAGE]);
  });
});

describe("the page's address changes while the form has changes (#89: ?type=, ?draft=)", () => {
  const BEFORE = "http://localhost:3000/dashboard";
  const NEXT = "http://localhost:3000/history?billId=1";
  const DRAFT = HERE + "?draft=1";
  const saved = () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: true };
    const guard = tab.attach(() => dirty.v);
    guard.changeAddress(DRAFT); // the first save of the draft
    expect(tab.url()).toBe(DRAFT);
    return { tab, guard, dirty };
  };

  it("saved, then opened: Back shows the form page once, under the address it had last", () => {
    const { tab, guard } = saved();
    guard.changeAddress(HERE + "?type=equal"); // opened: the draft is gone
    guard.leave(NEXT);
    tab.run();
    expect(tab.asked).toEqual([]);
    expect(tab.url()).toBe(NEXT);
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE + "?type=equal", BEFORE]);
  });

  it("Back and stay keeps the draft in the address, also for a reload, and still asks once per press", () => {
    const { tab } = saved();
    expect(tab.pressBack()).toBe(DRAFT);
    expect(tab.pressBack()).toBe(DRAFT);
    tab.answer.v = true;
    expect(tab.pressBack()).toBe(BEFORE);
    expect(tab.asked).toEqual([UNSAVED_MESSAGE, UNSAVED_MESSAGE, UNSAVED_MESSAGE]);
  });

  it("Back and discard goes to the page before the form in one press", () => {
    const { tab } = saved();
    tab.answer.v = true;
    expect(tab.pressBack()).toBe(BEFORE);
    expect(tab.asked).toEqual([UNSAVED_MESSAGE]);
  });

  it("Back and discard from a #fragment of the new address goes past the form page", () => {
    const { tab } = saved();
    tab.clickLink(DRAFT + "#items");
    tab.answer.v = true;
    expect(tab.pressBack()).toBe(BEFORE);
  });

  it("a confirmed link: Back returns to the draft, then to the page before", () => {
    const { tab } = saved();
    tab.answer.v = true;
    tab.clickLink(NEXT);
    expect([tab.pressBack(), tab.pressBack()]).toEqual([DRAFT, BEFORE]);
  });

  it("the form turning clean takes the spare entry away and keeps the address", () => {
    const { tab, guard, dirty } = saved();
    dirty.v = false;
    guard.sync();
    guard.changeAddress(DRAFT + "&type=equal"); // changed again before the step back lands
    tab.run();
    expect(tab.url()).toBe(DRAFT + "&type=equal");
    expect(tab.pressBack()).toBe(BEFORE);
  });

  it("a clean form: only the address changes, and Back leaves", () => {
    const tab = browserTab(BEFORE, HERE);
    tab.attach(() => false).changeAddress(DRAFT);
    expect(tab.url()).toBe(DRAFT);
    expect(tab.pressBack()).toBe(BEFORE);
  });
});

describe("navigating in code through the guard (#68)", () => {
  const BEFORE = "http://localhost:3000/dashboard";
  const ITEM = "http://localhost:3000/history?billId=7";

  it("a dirty form: the bell asks the same question as a link; 'stay' keeps the page and the single spare entry", () => {
    const tab = browserTab(BEFORE, HERE);
    tab.attach(() => true);
    tab.visit(ITEM); // answered "stay"
    expect(tab.asked).toEqual([UNSAVED_MESSAGE]);
    expect(tab.url()).toBe(HERE);
    expect(tab.pressBack()).toBe(HERE); // Back still asks first
    expect(tab.asked).toEqual([UNSAVED_MESSAGE, UNSAVED_MESSAGE]);
  });

  it("a dirty form: 'leave' opens the item, and Back returns to the form page once, then to the page before", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    tab.answer.v = true;
    tab.visit(ITEM);
    expect(tab.asked).toEqual([UNSAVED_MESSAGE]);
    expect(tab.url()).toBe(ITEM);
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE, BEFORE]);
  });

  it("a clean form: opens the item without asking, and one Back returns to the form page", () => {
    const tab = browserTab(BEFORE, HERE);
    tab.attach(() => false);
    tab.visit(ITEM);
    expect(tab.asked).toEqual([]);
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE, BEFORE]);
  });

  it("the session-expired redirect never asks, and Back afterwards shows the form page once", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    tab.visit("http://localhost:3000/login?sessionExpired=1", { ask: false }); // the answer is "stay", yet it goes
    expect(tab.asked).toEqual([]);
    expect(tab.url()).toBe("http://localhost:3000/login?sessionExpired=1");
    expect([tab.pressBack(), tab.pressBack()]).toEqual([HERE, BEFORE]);
  });

  it("an item on the page being edited (same route, another query): asks, and the guard stays armed after 'leave'", () => {
    const tab = browserTab(BEFORE, "http://localhost:3000/history?billId=3");
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    tab.answer.v = true;
    tab.visitStaying("http://localhost:3000/history?billId=7");
    expect(tab.asked).toEqual([UNSAVED_MESSAGE]);
    // the page stays mounted and dirty: Back must still ask, not slip through
    tab.pressBack();
    expect(tab.asked).toEqual([UNSAVED_MESSAGE, UNSAVED_MESSAGE]);
  });

  it("an item that is the page itself: no question, nothing changes", () => {
    const tab = browserTab(BEFORE, HERE);
    const dirty = { v: false };
    const guard = tab.attach(() => dirty.v);
    dirty.v = true;
    guard.sync();
    tab.visitStaying(HERE);
    expect(tab.asked).toEqual([]);
    tab.pressBack();
    expect(tab.asked).toEqual([UNSAVED_MESSAGE]);
  });

  it("with no guard on the page, it just navigates", async () => {
    vi.resetModules(); // earlier tests leave their guards attached
    const fresh = await import("@/lib/client/unsavedGuard");
    let went = "";
    expect(fresh.navigateGuarded(ITEM, (u) => void (went = u))).toBe(true);
    expect(went).toBe(ITEM);
  });
});
