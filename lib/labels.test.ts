import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import OpenBillPage from "@/app/(user)/open-bill/page";
import NewBillPage from "@/app/(user)/open-bill/new/page";
import AdminBillsPage from "@/app/admin/bills/page";
import { TypeSwitch } from "@/components/createBill/kit";
import { SPLIT_TYPES } from "@/lib/billParticipants";
import { SPLIT_TYPE_ORDER } from "@/lib/labels";

const address = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(address.query),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => "/",
}));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: null, status: "loading" }) }));

// Ticket #100: the owner chose one order for the ways of splitting on every
// screen: equal, by item, percent. The names below are the ticket's own.
const IN_ORDER = [
  ["equal", "หารเท่ากัน"],
  ["personal", "ตามรายการ"],
  ["percentage", "ตามสัดส่วน"],
] as const;
const NAMES = IN_ORDER.map(([, name]) => name);
/** Each `?type=` and the tab it opens; anything unknown opens the first. */
const TAB_FOR: Array<[string, string]> = [...IN_ORDER.map(([type, name]): [string, string] => [type, name]), ["bogus", "หารเท่ากัน"], ["", "หารเท่ากัน"]];

const tabsOf = (html: string) =>
  [...html.matchAll(/role="radio" aria-checked="(true|false)"[^>]*>([^<]+)</g)].map((m) => ({ open: m[1] === "true", name: m[2] }));

describe("the ways of splitting come in one order", () => {
  it("is equal, by item, percent, and leaves none out", () => {
    expect(SPLIT_TYPE_ORDER).toEqual(["equal", "personal", "percentage"]);
    expect([...SPLIT_TYPE_ORDER].sort()).toEqual([...SPLIT_TYPES].sort());
  });

  it.each(IN_ORDER)("the form's tabs show that order with %s open", (value) => {
    const html = renderToStaticMarkup(createElement(TypeSwitch, { value, onChange: () => {} }));
    expect(tabsOf(html).map((t) => t.name)).toEqual(NAMES);
  });

  it("the chooser shows that order, and each card links to its own type", () => {
    const html = renderToStaticMarkup(createElement(OpenBillPage));
    const cards = [...html.matchAll(/href="\/open-bill\/new\?type=(\w+)".*?font-display[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(cards).toEqual(IN_ORDER);
  });

  it("the admin bill filter shows that order after 'every way', by name", () => {
    const html = renderToStaticMarkup(createElement(AdminBillsPage));
    const select = html.match(/<select id="bill-split".*?<\/select>/)?.[0] ?? "";
    const options = [...select.matchAll(/<option value="(\w*)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(options).toEqual([["", "ทุกวิธีหาร"], ...IN_ORDER]);
  });

  it.each(TAB_FOR)("?type=%s opens the tab %s", (type, name) => {
    address.query = type ? `type=${type}` : "";
    const open = tabsOf(renderToStaticMarkup(createElement(NewBillPage))).filter((t) => t.open);
    expect(open.map((t) => t.name)).toEqual([name]);
  });
});

// Ticket #56 review: a screen that names the ways of splitting reads the names
// from lib/labels and keeps no copy, so a rename changes every screen.
describe("the names of the ways of splitting have no copies", () => {
  it.each(["components/createBill/kit.tsx", "app/(user)/open-bill/page.tsx", "app/admin/bills/page.tsx"])("%s", (file) => {
    const src = readFileSync(file, "utf8");
    expect(src).toContain("splitTypeLabel");
    for (const name of NAMES) expect(src).not.toMatch(new RegExp(`["'\x60>]\\s*${name}\\s*["'\x60<]`));
  });
});
