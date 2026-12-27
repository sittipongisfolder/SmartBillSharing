import http from "node:http";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// Seam 3 of spec #12 (ticket #37): the real route on a real MongoDB; the
// session and the providers are stood in for.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));

import ServiceHealth from "@/models/serviceHealth";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import * as route from "@/app/api/admin/service-health/quota/route";

const KEYS = {
  SLIPOK_BRANCH_ID: "env-branch",
  SLIPOK_API_KEY: "env-slipok",
  TYPHOON_API_KEY: "env-typhoon",
  LINE_CHANNEL_ACCESS_TOKEN: "env-line",
  CLOUDINARY_CLOUD_NAME: "env-cloud",
  CLOUDINARY_API_KEY: "env-cloud-key",
  CLOUDINARY_API_SECRET: "env-cloud-secret",
};
const LINE_QUOTA = "https://api.line.me/v2/bot/message/quota";
const LINE_USED = "https://api.line.me/v2/bot/message/quota/consumption";
const SLIPOK = "https://api.slipok.com/api/line/apikey/env-branch/quota";
const CLOUDINARY = "https://api.cloudinary.com/v1_1/env-cloud/usage";
const SAID = "provider-text-0812345678";
const OLD = new Date("2026-12-01T03:00:00Z");

const json = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
type Reply = () => Response | Promise<Response>;
const well = (): Record<string, Reply> => ({
  [LINE_QUOTA]: () => json({ type: "limited", value: 200 }),
  [LINE_USED]: () => json({ totalUsage: 120 }),
  [SLIPOK]: () => json({ success: true, data: { quota: 480, overQuota: 0 } }),
  [CLOUDINARY]: () => json({ plan: "Free", credits: { usage: 1.25, limit: 25, used_percent: 5 } }),
});

let replies: Record<string, Reply>;
let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
let logs: ReturnType<typeof vi.spyOn>[];
const realFetch = globalThis.fetch;
const rows = () => mongoose.connection.db!.collection("servicehealths");
const stored = async (key: string) => rows().findOne({ _id: key as never });

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  await clearTestMongo();
  for (const [name, value] of Object.entries(KEYS)) vi.stubEnv(name, value);
  replies = well();
  fetchMock = vi.fn(async (url: string) => {
    const reply = replies[url];
    if (!reply) throw new Error(`Not a quota endpoint: ${url}`);
    return reply();
  });
  vi.stubGlobal("fetch", fetchMock);
  logs = (["log", "info", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  getServerSession.mockResolvedValue({ user: { id: "a", role: "admin" } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function press() {
  const res = await route.POST();
  const body = await res.json();
  const of = (key: string) => body.checks?.find((c: { key: string }) => c.key === key);
  return { res, body, of };
}

describe("POST /api/admin/service-health/quota", () => {
  it("is a POST only: a link or a prefetch cannot make the calls", () => {
    const methods = ["GET", "HEAD", "PUT", "PATCH", "DELETE", "POST"].filter((m) => m in route);
    expect(methods).toEqual(["POST"]);
  });

  it("every provider's figure with the time it was read, in the answer and in the row", async () => {
    const before = Date.now();
    const { res, body } = await press();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const quotas = {
      slipok: { remaining: 480, used: 0, unit: "slips" },
      line: { used: 120, limit: 200, unit: "messages" },
      cloudinary: { used: 1.25, limit: 25, unit: "credits" },
    };
    expect(body).toEqual({
      ok: true,
      checks: Object.entries(quotas).map(([key, quota]) => ({ key, ok: true, quota, quotaCheckedAt: expect.any(String) })),
    });
    for (const check of body.checks) {
      const at = Date.parse(check.quotaCheckedAt);
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(Date.now());
      // Nothing else: a quota read is no use of the service, so no success and no failure.
      expect(await stored(check.key)).toEqual({ _id: check.key, quota: check.quota, quotaCheckedAt: new Date(at) });
    }
    expect(await rows().countDocuments()).toBe(3);
  });

  it("calls the documented read-only endpoints once each, by GET, with the key in a header", async () => {
    await press();
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([CLOUDINARY, LINE_QUOTA, LINE_USED, SLIPOK].sort());
    const sent = Object.fromEntries(fetchMock.mock.calls.map(([url, init]) => [url, init]));
    for (const init of Object.values(sent)) {
      expect(init).toMatchObject({ method: "GET", cache: "no-store", redirect: "manual" });
      expect(init).not.toHaveProperty("body");
    }
    expect(sent[LINE_QUOTA]?.headers).toEqual({ Authorization: "Bearer env-line" });
    expect(sent[LINE_USED]?.headers).toEqual({ Authorization: "Bearer env-line" });
    expect(sent[SLIPOK]?.headers).toEqual({ "x-authorization": "env-slipok" });
    expect(sent[CLOUDINARY]?.headers).toEqual({ Authorization: `Basic ${btoa("env-cloud-key:env-cloud-secret")}` });
  });

  it("no limit: LINE's type none and a Cloudinary plan without one store no limit, also over an old one", async () => {
    await press();
    replies[LINE_QUOTA] = () => json({ type: "none" });
    replies[CLOUDINARY] = () => json({ credits: { usage: 3 } });
    const { of } = await press();
    expect(of("line").quota).toEqual({ used: 120, unit: "messages" });
    expect(of("cloudinary").quota).toEqual({ used: 3, unit: "credits" });
    expect((await stored("line"))!.quota).toEqual({ used: 120, unit: "messages" });
    expect((await stored("cloudinary"))!.quota).toEqual({ used: 3, unit: "credits" });
  });

  it("SlipOK past its package: nothing left, and how many went beyond it", async () => {
    replies[SLIPOK] = () => json({ success: true, data: { quota: 0, overQuota: 15 } });
    expect((await press()).of("slipok").quota).toEqual({ remaining: 0, used: 15, unit: "slips" });
  });

  const lost = () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }));
  it.each<[string, string, string, Reply, string, number | null]>([
    ["LINE's limit is refused", "line", LINE_QUOTA, () => json({ message: SAID }, 401), "key_rejected", 401],
    ["LINE's use fails, the limit is there", "line", LINE_USED, () => json({ message: SAID }, 500), "provider_error", 500],
    ["LINE, too many calls", "line", LINE_USED, () => json({ message: SAID }, 429), "limit_reached", 429],
    ["SlipOK rejects the key", "slipok", SLIPOK, () => json({ code: 1002, message: SAID }, 401), "key_rejected", 401],
    ["SlipOK's own code with 400", "slipok", SLIPOK, () => json({ code: 1003, message: SAID }, 400), "limit_reached", 400],
    ["SlipOK's own code inside a 200", "slipok", SLIPOK, () => json({ success: false, code: 1001, message: SAID }), "key_rejected", null],
    ["SlipOK is down with a page", "slipok", SLIPOK, () => json(`<html>${SAID}</html>`, 502), "provider_error", 502],
    ["Cloudinary cannot be reached", "cloudinary", CLOUDINARY, lost, "unreachable", null],
    ["Cloudinary's own rate limit", "cloudinary", CLOUDINARY, () => json({ error: { message: SAID } }, 420), "limit_reached", 420],
    ["Cloudinary moved", "cloudinary", CLOUDINARY, () => new Response(null, { status: 302, headers: { location: `https://${SAID}.example` } }), "unreadable", 302],
    ["Cloudinary does not know the address", "cloudinary", CLOUDINARY, () => json({ error: { message: SAID } }, 404), "unreadable", 404],
  ])("%s: a closed reason, its old figure and time stay, the others have theirs", async (_name, key, url, reply, failureCode, failureStatus) => {
    const old = { _id: key, quota: { used: 7, limit: 9, unit: "messages" }, quotaCheckedAt: OLD, lastSuccessAt: OLD };
    await rows().insertOne(old as never);
    replies[url] = reply;
    const { res, body, of } = await press();
    expect(res.status).toBe(200);
    expect(of(key)).toEqual({ key, ok: false, failureCode, failureStatus });
    expect(await stored(key)).toEqual(old);
    expect(body.checks.filter((c: { ok: boolean }) => c.ok)).toHaveLength(2);
    expect(await rows().countDocuments({ quotaCheckedAt: { $gt: OLD } })).toBe(2);
  });

  // Untrusted answers: a figure that is not a plain count is no figure.
  const BAD = ["120", "abc", null, -1, 1e300, true, [120], { value: 120 }];
  const bad: Array<[string, string, string, unknown]> = [
    ...BAD.map((v): [string, string, string, unknown] => ["line", LINE_QUOTA, "value", { type: "limited", value: v }]),
    ...[...BAD, 1.5].map((v): [string, string, string, unknown] => ["line", LINE_USED, "totalUsage", { totalUsage: v }]),
    ...[...BAD, 1.5].map((v): [string, string, string, unknown] => ["slipok", SLIPOK, "quota", { success: true, data: { quota: v, overQuota: 0 } }]),
    ...BAD.map((v): [string, string, string, unknown] => ["slipok", SLIPOK, "overQuota", { success: true, data: { quota: 5, overQuota: v } }]),
    // Usage below zero is what production answers (#134); only an absurd one is a mistake.
    ...BAD.map((v) => (v === -1 ? -1e300 : v)).map((v): [string, string, string, unknown] => ["cloudinary", CLOUDINARY, "usage", { credits: { usage: v, limit: 25 } }]),
    ...BAD.filter((v) => v !== null).map((v): [string, string, string, unknown] => ["cloudinary", CLOUDINARY, "limit", { credits: { usage: 1, limit: v } }]),
    ["line", LINE_QUOTA, "no value", { type: "limited" }],
    ["line", LINE_QUOTA, "unknown type", { type: SAID, value: 200 }],
    ["slipok", SLIPOK, "no success", { data: { quota: 5, overQuota: 0 } }],
    ["slipok", SLIPOK, "success false", { success: false, data: { quota: 5, overQuota: 0 } }],
    ["slipok", SLIPOK, "no data", { success: true, message: SAID }],
    ["cloudinary", CLOUDINARY, "a plan without credits", { transformations: { usage: 1, limit: 2 } }],
    ...[LINE_QUOTA, LINE_USED, SLIPOK, CLOUDINARY].flatMap((url) =>
      ["null", "[]", '"text"', "", "<html>", '{"a":NaN}'].map((text): [string, string, string, unknown] => [
        url === SLIPOK ? "slipok" : url === CLOUDINARY ? "cloudinary" : "line", url, "whole answer", text,
      ]),
    ),
  ];
  it.each(bad)("%s could not be read: %s, %s = %j", async (key, url, _field, answer) => {
    replies[url] = () => json(answer);
    const { of } = await press();
    expect(of(key)).toEqual({ key, ok: false, failureCode: "unreadable", failureStatus: null });
    expect(await stored(key)).toBeNull();
  });

  it("no key: says so and calls nobody for it; Typhoon has no endpoint and is not in the answer", async () => {
    vi.stubEnv("SLIPOK_API_KEY", undefined);
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "");
    vi.stubEnv("CLOUDINARY_API_SECRET", undefined);
    const { body } = await press();
    expect(body.checks).toEqual(
      ["slipok", "line", "cloudinary"].map((key) => ({ key, ok: false, failureCode: "not_configured", failureStatus: null })),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await rows().countDocuments()).toBe(0);
  });

  it("no provider text, key or address in the answer, the rows or the log", async () => {
    // A key that a header refuses: fetch's own error quotes it.
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "env-line\nbroken");
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (url.startsWith("https://api.line.me/") ? realFetch(url, init) : fetchMock(url, init)));
    replies[SLIPOK] = () => json({ success: true, message: SAID, data: { quota: 5, overQuota: 0, note: SAID } });
    replies[CLOUDINARY] = () => Promise.reject(new Error(`${SAID} env-cloud-secret`));
    const { body, of } = await press();
    expect(of("line")).toMatchObject({ ok: false, failureCode: "unreachable" });
    const all = JSON.stringify([body, await rows().find().toArray(), logs.map((l) => l.mock.calls)]);
    expect(all).toContain("slips");
    for (const secret of [SAID, ...Object.values(KEYS), "https://"]) expect(all).not.toContain(secret);
  });

  it("Cloudinary's usage below zero, as production answers: nothing is used", async () => {
    replies[CLOUDINARY] = () => json({ plan: "Free", credits: { usage: -0.02, limit: 25, used_percent: -0.08 } });
    expect((await press()).of("cloudinary")).toMatchObject({ ok: true, quota: { used: 0, limit: 25, unit: "credits" } });
    expect((await stored("cloudinary"))?.quota).toEqual({ used: 0, limit: 25, unit: "credits" });
  });

  it("Cloudinary's limit null: a plan without a limit, no figure for it", async () => {
    replies[CLOUDINARY] = () => json({ credits: { usage: 3.5, limit: null } });
    expect((await press()).of("cloudinary")).toMatchObject({ ok: true, quota: { used: 3.5, unit: "credits" } });
    expect((await stored("cloudinary"))?.quota).toEqual({ used: 3.5, unit: "credits" });
  });

  it("two presses at once: both answer, one row each, no error", async () => {
    const both = await Promise.all([press(), press()]);
    for (const { body } of both) expect(body.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(await rows().countDocuments()).toBe(3);
    expect(logs.flatMap((l) => l.mock.calls)).toEqual([]);
  });

  it("an older figure that is written last does not replace a newer one", async () => {
    const later = new Date(Date.now() + 60_000);
    const newer = { _id: "line", quota: { used: 150, limit: 200, unit: "messages" }, quotaCheckedAt: later };
    await rows().insertOne(newer as never);
    await press();
    expect(await stored("line")).toEqual(newer);
  });

  it("a write that fails: the figures are answered all the same", async () => {
    vi.spyOn(ServiceHealth, "updateOne").mockImplementation(() => {
      throw new Error("mongodb://user:password@host");
    });
    const { body } = await press();
    expect(body.checks.map((c: { ok: boolean }) => c.ok)).toEqual([true, true, true]);
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain("password");
  });

  it("10 presses in 10 minutes for all Admins together; the next one is told to wait and calls nobody", async () => {
    for (let i = 0; i < 10; i += 1) {
      getServerSession.mockResolvedValue({ user: { id: `admin-${i % 2}`, role: "admin" } });
      expect((await press()).res.status).toBe(200);
    }
    await rows().deleteMany({});
    fetchMock.mockClear();
    getServerSession.mockResolvedValue({ user: { id: "admin-3", role: "admin" } });
    const { res, body } = await press();
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({ ok: false, error: expect.stringMatching(/ถี่เกินไป.*10 นาที/) });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await rows().countDocuments()).toBe(0);
  });

  // Every provider would answer and be stored if the guard were gone.
  it.each([
    ["a User", { user: { id: "u", role: "user" } }, 403],
    ["nobody", null, 401],
  ])("refuses %s: nothing fetched, nothing stored", async (_who, session, status) => {
    getServerSession.mockResolvedValue(session);
    const { res, body } = await press();
    expect(res.status).toBe(status);
    expect(body).toEqual({ ok: false, error: expect.stringMatching(/[ก-๙]/) });
    expect(fetchMock).not.toHaveBeenCalled();
    const collections = await mongoose.connection.db!.collections();
    expect(await Promise.all(collections.map((c) => c.countDocuments()))).toEqual(collections.map(() => 0));
  });
});

describe("a provider that does not answer in time", () => {
  let server: http.Server;
  let base: string;
  let closed: string[];
  beforeAll(async () => {
    // /never says nothing; /half and /half500 send the head and a part of the body, then nothing.
    server = http.createServer((req, res) => {
      res.on("close", () => closed.push(req.url!));
      if (req.url?.startsWith("/half")) {
        res.writeHead(req.url === "/half500" ? 500 : 200, { "Content-Type": "application/json" });
        res.write('{"success":true,');
      }
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it.each([
    ["LINE's use", "line", LINE_USED, "/never"],
    ["SlipOK, half way through its answer", "slipok", SLIPOK, "/half"],
    ["Cloudinary", "cloudinary", CLOUDINARY, "/never"],
  ])("%s: cut off after 4 s, the connection closed, the others answered", async (_name, key, slow, path) => {
    closed = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (url === slow ? realFetch(base + path, init) : fetchMock(url, init)));
    const start = Date.now();
    const { body, of } = await press();
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(3_900);
    expect(took).toBeLessThan(5_500);
    expect(of(key)).toEqual({ key, ok: false, failureCode: "timeout", failureStatus: null });
    expect(body.checks.filter((c: { ok: boolean }) => c.ok)).toHaveLength(2);
    await vi.waitFor(() => expect(closed).toEqual([path]));
  }, 15_000);

  it("LINE refuses one call while the other hangs: told at once, and the hanging call is ended", async () => {
    closed = [];
    const arrived = new Promise((done) => server.once("request", done));
    replies[LINE_QUOTA] = () => arrived.then(() => json({ message: SAID }, 401));
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (url === LINE_USED ? realFetch(`${base}/never`, init) : fetchMock(url, init)));
    const start = Date.now();
    const { of } = await press();
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(of("line")).toEqual({ key: "line", ok: false, failureCode: "key_rejected", failureStatus: 401 });
    await vi.waitFor(() => expect(closed).toEqual(["/never"]));
  }, 15_000);

  it("a 500 whose body never ends is the provider's error, not a slow answer", async () => {
    closed = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (url === SLIPOK ? realFetch(`${base}/half500`, init) : fetchMock(url, init)));
    const { of } = await press();
    expect(of("slipok")).toEqual({ key: "slipok", ok: false, failureCode: "provider_error", failureStatus: 500 });
  }, 15_000);

  it("all of them at once: 4 s, not 12", async () => {
    closed = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => realFetch(`${base}/never`, init));
    const start = Date.now();
    const { body } = await press();
    expect(Date.now() - start).toBeLessThan(5_500);
    expect(body.checks.map((c: { failureCode: string }) => c.failureCode)).toEqual(["timeout", "timeout", "timeout"]);
  }, 15_000);
});
