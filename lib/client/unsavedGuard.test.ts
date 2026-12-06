import { describe, expect, it } from "vitest";
import {
  attachUnsavedGuard,
  clickLeavesPage,
  createFormHasInput,
  isDirty,
  UNSAVED_MESSAGE,
} from "@/lib/client/unsavedGuard";

const plainClick = { defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
const HERE = "http://localhost:3000/open-bill/create-equal";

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
      history: { pushState: (s) => void pushes.push(s), back: () => void backs++, state: null },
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
    const t = setup({ v: true }, { v: true });
    expect(t.link().prevented).toBe(false);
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

  it("does not ask after allowLeave (a save that navigates on purpose)", () => {
    const t = setup({ v: true });
    t.guard.allowLeave();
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
