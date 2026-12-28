import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// #147: the Owner reminds everyone who still owes on a bill. The session is
// stood in for and LINE is the stubbed global fetch; the routes, the senders,
// mongoose and the database are real.
const { getServerSession } = vi.hoisted(() => {
  process.env.PUBLIC_APP_URL = "https://app.example.com";
  return { getServerSession: vi.fn() };
});
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import Notification from "@/models/notification";
import RateLimit from "@/models/rateLimit";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import * as t from "@/test/payAgain";
import { GET, POST } from "@/app/api/bills/[billId]/remind/route";
import { GET as readSettings, PATCH as saveSettings } from "@/app/api/notifications/settings/route";

const sent: Array<{ to: string; text: string; all: string }> = [];
let lineWorks = true;

beforeAll(async () => {
  await startTestMongo();
  await RateLimit.init();
}, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  vi.useRealTimers();
  sent.length = 0;
  lineWorks = true;
  await clearTestMongo();
  await t.seedPeople();
  vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "test-token");
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (!String(url).startsWith("https://api.line.me/")) throw new Error(`unexpected network call to ${url}`);
    if (!lineWorks) return new Response("quota", { status: 429 });
    const { to, messages } = JSON.parse(init.body);
    sent.push({ to, text: messages[0].text, all: init.body });
    return new Response("{}");
  });
  await linkLine(t.ann, "U-ann");
  // Ann owes 60 of 100, Bob all of his 100, the Guest 100.
  await t.storeBill([t.row.olive(), t.row.ann({ paidAmount: 40 }), t.row.bob(), t.row.guest()]);
});

const users = () => t.db().collection("users");
const notices = () => t.db().collection("notifications").find().toArray();
const linkLine = (_id: typeof t.ann, userId: string) => users().updateOne({ _id }, { $set: { line: { userId, linkedAt: t.LONG_AGO }, lineNotifyEnabled: true } });
const as = (who: typeof t.ann | null) => getServerSession.mockResolvedValueOnce(who && t.sessionOf(who));
type Row = { name: string; outcome?: string; state?: string };
async function call(route: typeof POST, who: typeof t.ann | null) {
  as(who);
  const res = await route(t.jsonRequest("POST"), t.params);
  const body = (await res.json()) as { error?: string; results?: Row[]; people?: Row[] };
  return { status: res.status, error: body.error, rows: (body.results ?? body.people)?.map((r) => `${r.name} ${r.outcome ?? r.state}`) };
}
const remind = (who: typeof t.ann | null = t.olive) => call(POST, who);
const list = (who: typeof t.ann | null = t.olive) => call(GET, who);

describe("the Owner reminds", () => {
  it("everyone who still owes, for what is left, and nobody else", async () => {
    expect(await list()).toMatchObject({ status: 200, rows: ["Ann ready", "Bob ready"] });
    expect(await remind()).toMatchObject({ status: 200, rows: ["Ann line", "Bob app"] });

    const stored = await notices();
    expect(stored.map((n) => String(n.userId)).sort()).toEqual([t.ann, t.bob].map(String).sort());
    const annNotice = stored.find((n) => String(n.userId) === String(t.ann))!;
    expect(annNotice).toMatchObject({ type: "PAYMENT_REMINDER", isRead: false, href: `/bills/${t.billId}/pay` });
    expect(annNotice.message).toContain("60.00");
    expect(annNotice.message).toContain("Olive");

    expect(sent.map((m) => m.to)).toEqual(["U-ann"]);
    expect(sent[0].text).toContain("60.00");
    expect(sent[0].all).toContain(`https://app.example.com/bills/${t.billId}/pay`);
    expect(await t.db().collection("auditlogs").findOne({ action: "PAYMENT_REMINDED" })).toMatchObject({ meta: { people: 2 } });
  });

  it("once a day: a second press sends nothing and says so", async () => {
    await remind();
    expect(await remind()).toMatchObject({ status: 200, rows: ["Ann today", "Bob today"] });
    expect(await list()).toMatchObject({ rows: ["Ann today", "Bob today"] });
    expect(sent).toHaveLength(1);
    expect(await notices()).toHaveLength(2);
  });

  it("once when two windows press together", async () => {
    getServerSession.mockResolvedValueOnce(t.sessionOf(t.olive)).mockResolvedValueOnce(t.sessionOf(t.olive));
    await Promise.all([POST(t.jsonRequest("POST"), t.params), POST(t.jsonRequest("POST"), t.params)]);
    expect(sent).toHaveLength(1);
    expect(await notices()).toHaveLength(2);
  });

  it("again on the next day in Bangkok, also when the person cleared their notices", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T16:59:00Z") }); // 23:59
    await remind();
    await t.db().collection("notifications").deleteMany({});
    expect((await remind()).rows).toEqual(["Ann today", "Bob today"]);
    vi.setSystemTime(new Date("2026-12-28T17:01:00Z")); // 00:01
    expect((await remind()).rows).toEqual(["Ann line", "Bob app"]);
  });

  it("without calling a failed LINE message sent; the notice in the app stands", async () => {
    lineWorks = false;
    expect((await remind()).rows).toEqual(["Ann lineFailed", "Bob app"]);
    expect(await notices()).toHaveLength(2);
    expect((await list()).rows).toEqual(["Ann today", "Bob today"]);
  });

  it("not somebody who turned reminders off; the rest are asked", async () => {
    as(t.ann);
    expect((await saveSettings(new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify({ remindersEnabled: false }) }))).status).toBe(200);
    expect((await remind()).rows).toEqual(["Ann off", "Bob app"]);
    expect(sent).toHaveLength(0);
    expect((await notices()).map((n) => String(n.userId))).toEqual([String(t.bob)]);
  });

  it("neither a deleted account nor an Admin", async () => {
    await users().updateOne({ _id: t.ann }, { $set: { deletedAt: new Date() } });
    await users().updateOne({ _id: t.bob }, { $set: { role: "admin" } });
    expect(await list()).toMatchObject({ rows: [] });
    expect((await remind()).status).toBe(409);
    expect(sent).toHaveLength(0);
    expect(await notices()).toHaveLength(0);
  });

  it("nobody when everyone paid or owes 0.00", async () => {
    await t.db().collection("bills").deleteMany({});
    await t.storeBill([t.row.olive(), t.row.ann(t.paid()), t.row.bob({ amount: 0 }), t.row.guest()]);
    expect((await remind()).status).toBe(409);
    expect(await notices()).toHaveLength(0);
  });
});

describe("the limits", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 11, n, 5));

  it("three reminders per person and bill in all, then nothing is sent and the Owner is told", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: day(1) });
    for (const n of [1, 2, 3]) {
      vi.setSystemTime(day(n));
      expect((await remind()).rows).toEqual(["Ann line", "Bob app"]);
    }
    vi.setSystemTime(day(4));
    expect((await list()).rows).toEqual(["Ann limit", "Bob limit"]);
    expect((await remind()).rows).toEqual(["Ann limit", "Bob limit"]);
    expect(sent).toHaveLength(3);
    expect(await notices()).toHaveLength(6);
  });

  it("does not spend one of the three on a reminder that failed, nor on a second press of the day", async () => {
    const spy = vi.spyOn(Notification, "create").mockRejectedValue(new Error("down") as never);
    expect((await remind()).rows).toEqual(["Ann failed", "Bob failed"]);
    spy.mockRestore();
    expect(await RateLimit.countDocuments({ key: /^remind-total:/, count: { $gt: 0 } })).toBe(0);
    await remind();
    expect((await remind()).rows).toEqual(["Ann today", "Bob today"]);
    const totals = await RateLimit.find({ key: /^remind-total:/ }).lean();
    expect(totals.map((row) => row.count)).toEqual([1, 1]);
  });

  it("counts every push of the month, and reminders stop using LINE at their share", async () => {
    await remind();
    const month = await RateLimit.find({ key: /^line-/ }).sort({ key: 1 }).lean();
    expect(month.map((row) => [row.key.replace(/:.*/, ""), row.count])).toEqual([["line-month", 1], ["line-reminders", 1]]);

    await RateLimit.deleteMany({ key: /^remind/ });
    await RateLimit.updateOne({ key: /^line-reminders:/ }, { $set: { count: 100 } });
    // Bob has no LINE: he is not told about a quota.
    expect((await remind()).rows).toEqual(["Ann appOnly", "Bob app"]);
    expect(sent).toHaveLength(1);
    expect(await notices()).toHaveLength(4);
    expect(await t.db().collection("auditlogs").countDocuments({ action: "PAYMENT_REMINDED" })).toBe(2);
  });

  it.each([
    ["the app's own count of the month", async () => void (await RateLimit.updateOne({ key: /^line-month:/ }, { $set: { count: 270 } }))],
    ["LINE's own figures, read this month", async () => void (await t.db().collection("servicehealths").insertOne({ service: "line", quota: { used: 180, limit: 200 }, quotaCheckedAt: new Date() }))],
  ])("keeps the last messages of the plan for other notices, by %s", async (_what, fill) => {
    await remind();
    await RateLimit.deleteMany({ key: /^remind/ });
    await fill();
    expect((await remind()).rows).toEqual(["Ann appOnly", "Bob app"]);
    expect(sent).toHaveLength(1);
  });

  it("gives each of many people reminded at once their LINE message", async () => {
    await linkLine(t.bob, "U-bob");
    for (const n of [1, 2, 3, 4, 5]) {
      await RateLimit.deleteMany({});
      sent.length = 0;
      expect((await remind()).rows, `round ${n}`).toEqual(["Ann line", "Bob line"]);
    }
    expect((await RateLimit.findOne({ key: /^line-reminders:/ }).lean())!.count).toBe(2);
  });

  it("lets one press use only the room that is left, and a person without LINE takes none of it", async () => {
    await linkLine(t.bob, "U-bob");
    // One message before the ones kept back.
    await RateLimit.create({ key: `line-month:${new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7)}`, count: 269, expiresAt: new Date(Date.now() + 86_400_000) });
    expect((await remind()).rows).toEqual(["Ann line", "Bob appOnly"]);
    expect(sent).toHaveLength(1);
    expect((await RateLimit.findOne({ key: /^line-reminders:/ }).lean())!.count).toBe(1);
  });

  it("does not trust figures LINE gave in an earlier month", async () => {
    await t.db().collection("servicehealths").insertOne({ service: "line", quota: { used: 299, limit: 300 }, quotaCheckedAt: new Date(Date.now() - 40 * 86_400_000) });
    expect((await remind()).rows).toEqual(["Ann line", "Bob app"]);
  });
});

describe("refused, with nothing sent or stored", () => {
  const nothing = async () => {
    expect(sent).toHaveLength(0);
    expect(await notices()).toHaveLength(0);
    expect(await RateLimit.countDocuments()).toBe(0);
  };

  it.each([
    ["a person on the bill", () => t.ann, 403],
    ["somebody else", () => t.cara, 403],
    ["an Admin", () => t.boss, 403],
    ["no session", () => null, 401],
  ])("%s", async (_who, who, status) => {
    expect((await remind(who())).status).toBe(status);
    expect(await list(who())).toMatchObject({ status, rows: undefined });
    await nothing();
  });

  it("a draft", async () => {
    await t.db().collection("bills").updateOne({ _id: t.billId }, { $set: { stage: "draft" } });
    expect((await remind()).status).toBe(409);
    await nothing();
  });
});

describe("the two switches in the settings", () => {
  const save = async (json: object) => {
    as(t.ann);
    return (await saveSettings(new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify(json) }))).status;
  };
  const read = async () => {
    as(t.ann);
    const { settings } = (await (await readSettings()).json()) as { settings: { dailySummaryEnabled: boolean; remindersEnabled: boolean } };
    return [settings.dailySummaryEnabled, settings.remindersEnabled];
  };

  it("are on by default and do not set each other back", async () => {
    expect(await read()).toEqual([true, true]);
    expect(await save({ remindersEnabled: false })).toBe(200);
    expect(await save({ dailySummaryEnabled: false })).toBe(200);
    expect(await read()).toEqual([false, false]);
    expect(await save({ dailySummaryEnabled: true })).toBe(200);
    expect(await read()).toEqual([true, false]);
  });

  it("refuse a value that is not on or off", async () => {
    expect(await save({ remindersEnabled: 3 })).toBe(400);
    expect(await save({})).toBe(400);
    expect(await read()).toEqual([true, true]);
  });
});
