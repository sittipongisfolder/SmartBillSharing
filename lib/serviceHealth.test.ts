import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Seams 1 and 2 of spec #12 (ticket #35): the classification as pure functions,
// and the recorder against a real MongoDB.
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: later }));

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { AfterContext } from "next/dist/server/after/after-context";
import { later, leftForLater, runAfterAnswer, replaceAfter } from "@/test/afterAnswer";
import ServiceHealth from "@/models/serviceHealth";
import {
  classifyHttpFailure,
  httpFailure,
  NOT_CONFIGURED,
  recordCronRun,
  recordServiceResult,
  slipOkFailure,
  thrownFailure,
  type ServiceOutcome,
} from "@/lib/serviceHealth";

describe("classifyHttpFailure", () => {
  it.each([
    [401, "key_rejected"],
    [403, "key_rejected"],
    [429, "limit_reached"],
    [500, "provider_error"],
    [502, "provider_error"],
    [503, "provider_error"],
    [504, "provider_error"],
    [200, null],
    [400, null],
    [404, null],
    [409, null],
    [413, null],
    [420, null],
    [422, null],
  ])("HTTP %i is %s", (status, code) => expect(classifyHttpFailure(status)).toBe(code));
});

describe("slipOkFailure", () => {
  const body = (code: unknown) => ({ success: false, code, message: "x" });
  it.each([
    [1001, "key_rejected"],
    [1002, "key_rejected"],
    [1003, "limit_reached"],
    [1004, "limit_reached"],
    [1009, "provider_error"],
  ])("%i is %s, with HTTP 400 or inside a 200", (code, want) => {
    expect(slipOkFailure(400, body(code))).toEqual({ ok: false, code: want, status: 400 });
    // A 200 is no failure status to show.
    expect(slipOkFailure(200, body(code))).toEqual({ ok: false, code: want });
  });

  it.each([1000, 1005, 1006, 1007, 1008, 1010, 1011, 1012, 1013, 1014])("%i is about the slip: only the HTTP status can count", (code) => {
    expect(slipOkFailure(400, body(code))).toBeNull();
    expect(slipOkFailure(200, body(code))).toBeNull();
    for (const status of [401, 403, 429, 500]) expect(slipOkFailure(status, body(code))).toEqual(httpFailure(status));
  });

  it("SlipOK's own reason is more exact than the HTTP status", () =>
    expect(slipOkFailure(401, body(1003))).toEqual({ ok: false, code: "limit_reached", status: 401 }));

  it.each<[string, unknown, boolean]>([
    ["text", { code: "1004" }, true],
    ["inside data", { success: false, data: { code: 1004 } }, true],
    ["an unknown code", { code: 9999 }, false],
    ["no code", { message: "x" }, false],
    ["other text", { code: "abc" }, false],
    ["no object", null, false],
  ])("reads the code: %s", (_name, answer, counts) => {
    expect(slipOkFailure(400, answer)).toEqual(counts ? { ok: false, code: "limit_reached", status: 400 } : null);
    expect(slipOkFailure(429, answer)).toEqual({ ok: false, code: "limit_reached", status: 429 });
  });
});

describe("httpFailure", () => {
  it("is the shared rule with the status", () => {
    expect(httpFailure(403)).toEqual({ ok: false, code: "key_rejected", status: 403 });
    expect(httpFailure(400)).toBeNull();
  });
});

describe("thrownFailure", () => {
  const named = (name: string) => Object.assign(new Error("secret text"), { name });
  it.each<[string, unknown, string]>([
    ["an abort", named("AbortError"), "timeout"],
    ["AbortSignal.timeout", named("TimeoutError"), "timeout"],
    ["fetch's own limit", new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }), "timeout"],
    ["a socket time limit", { code: "ETIMEDOUT" }, "timeout"],
    ["no route", new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }), "unreachable"],
    ["anything else", undefined, "unreachable"],
  ])("%s", (_name, error, code) => expect(thrownFailure(error)).toEqual({ ok: false, code }));
});

describe("the recorder", () => {
  let errorLog: ReturnType<typeof vi.spyOn>;
  const row = (id = "line") => mongoose.connection.db!.collection<{ _id: string }>("servicehealths").findOne({ _id: id });
  const at = (iso: string) => new Date(`2026-12-06T${iso}Z`);
  const record = (outcome: ServiceOutcome | null, when: Date) => recordServiceResult("line", outcome, when);

  beforeAll(startTestMongo, 180_000);
  afterAll(stopTestMongo);
  beforeEach(async () => {
    await clearTestMongo();
    errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => {
    replaceAfter(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await runAfterAnswer();
  });

  it("keeps a success and a failure apart, each with its own time", async () => {
    record({ ok: true }, at("10:00:00"));
    record({ ok: false, code: "limit_reached", status: 429 }, at("11:00:00"));
    await runAfterAnswer();
    expect(await row()).toEqual({
      _id: "line",
      lastSuccessAt: at("10:00:00"),
      lastFailureAt: at("11:00:00"),
      lastFailureCode: "limit_reached",
      lastFailureStatus: 429,
    });
  });

  it("a failure without a status takes the older one's status away", async () => {
    record({ ok: false, code: "provider_error", status: 503 }, at("10:00:00"));
    await runAfterAnswer();
    record({ ok: false, code: "timeout" }, at("11:00:00"));
    await runAfterAnswer();
    expect(await row()).toEqual({ _id: "line", lastFailureAt: at("11:00:00"), lastFailureCode: "timeout" });
  });

  it("an older result that is written last changes nothing", async () => {
    record({ ok: true }, at("12:00:00"));
    record({ ok: false, code: "key_rejected", status: 401 }, at("12:00:00"));
    await runAfterAnswer();
    const before = await row();
    record({ ok: true }, at("11:00:00"));
    record({ ok: false, code: "timeout" }, at("11:00:00"));
    record({ ok: false, code: "provider_error", status: 500 }, at("11:30:00"));
    await runAfterAnswer();
    expect(await row()).toEqual(before);
  });

  it("many first results at once make one row that holds the newest", async () => {
    for (let s = 0; s < 40; s += 1) {
      const when = at(`10:00:${String(s).padStart(2, "0")}`);
      record(s % 2 ? { ok: true } : { ok: false, code: "provider_error", status: 500 + s }, when);
    }
    await runAfterAnswer();
    expect(await ServiceHealth.countDocuments()).toBe(1);
    expect(await row()).toMatchObject({ lastSuccessAt: at("10:00:39"), lastFailureAt: at("10:00:38"), lastFailureStatus: 538 });
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("takes the time when the answer came, not when the row is written", async () => {
    const before = Date.now();
    recordServiceResult("line", { ok: true });
    const answered = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await runAfterAnswer();
    const stored = ((await row()) as unknown as { lastSuccessAt: Date }).lastSuccessAt.getTime();
    expect(stored).toBeGreaterThanOrEqual(before);
    expect(stored).toBeLessThanOrEqual(answered);
  });

  it("nothing to record leaves no work behind", () => {
    recordServiceResult("line", null);
    expect(leftForLater()).toBe(0);
  });

  it.each(["production", "preview", "development", undefined])("a missing key is recorded with VERCEL_ENV=%s", async (env) => {
    vi.stubEnv("VERCEL_ENV", env);
    record(NOT_CONFIGURED, at("10:00:00"));
    await runAfterAnswer();
    expect(await row()).toEqual({ _id: "line", lastFailureAt: at("10:00:00"), lastFailureCode: "not_configured" });
  });

  // Next's own class: it runs a function only when the response closes, which
  // never comes when the person has left before the provider answered.
  it("the person has left: the row is written and the function is let go", async () => {
    const kept: Array<Promise<unknown>> = [];
    const context = new AfterContext({ waitUntil: (p) => void kept.push(p), onClose: () => {}, onTaskError: undefined });
    replaceAfter((task) => context.after(task));
    record({ ok: true }, at("10:00:00"));
    expect(kept).toHaveLength(1);
    const gaveUp = new Promise((_resolve, reject) => setTimeout(() => reject(new Error("never let go")), 1_000));
    await Promise.race([Promise.all(kept), gaveUp]);
    expect(await row()).toEqual({ _id: "line", lastSuccessAt: at("10:00:00") });
  });

  it("outside a request, where `after` throws, the row is still written", async () => {
    replaceAfter(() => { throw new Error("`after` was called outside a request scope"); });
    record({ ok: true }, at("10:00:00"));
    await vi.waitFor(async () => expect(await row()).toEqual({ _id: "line", lastSuccessAt: at("10:00:00") }));
  });

  it("a first write that loses to another first write is done again", async () => {
    vi.spyOn(ServiceHealth, "updateOne").mockRejectedValueOnce(Object.assign(new Error("E11000"), { code: 11000 }));
    record({ ok: true }, at("10:00:00"));
    await runAfterAnswer();
    expect(await row()).toEqual({ _id: "line", lastSuccessAt: at("10:00:00") });
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("a write that fails is logged by name only and thrown to nobody", async () => {
    vi.spyOn(ServiceHealth, "updateOne").mockImplementation(() => {
      throw new Error("mongodb://user:password@host");
    });
    record({ ok: true }, at("10:00:00"));
    await expect(runAfterAnswer()).resolves.toBeUndefined();
    expect(errorLog.mock.calls).toEqual([["Service status write failed:", "line", "Error"]]);
  });

  it("a write that never ends is given up, so it cannot keep the function alive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(ServiceHealth, "updateOne").mockReturnValue(new Promise(() => {}) as never);
    record({ ok: true }, at("10:00:00"));
    const done = runAfterAnswer();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(done).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  const counts = { processed: 3, failedUsers: 0, linePushFailed: 0 };
  const cronRow = () => row("daily-cron");

  it.each([
    [counts, "ok"],
    // LINE refused someone (blocked, say): counted, and no fault of the run.
    [{ ...counts, linePushFailed: 2 }, "ok"],
    [{ ...counts, failedUsers: 1 }, "with_errors"],
  ])("a cron run with %o is %s", async (ran, result) => {
    await recordCronRun({ startedAt: at("09:00:00"), counts: ran });
    expect(await cronRow()).toEqual({
      _id: "daily-cron",
      lastRunAt: at("09:00:00"),
      lastRunResult: result,
      lastRunCounts: ran,
      // Only a run in which every summary went out is a success.
      ...(result === "ok" ? { lastSuccessAt: at("09:00:00") } : {}),
    });
  });

  it("a cron run that crashed keeps the older success and says crashed", async () => {
    await recordCronRun({ startedAt: at("08:00:00"), counts });
    await recordCronRun({ startedAt: at("09:00:00"), counts: { ...counts, processed: 1 }, crashed: true });
    const crashed = {
      _id: "daily-cron",
      lastRunAt: at("09:00:00"),
      lastRunResult: "crashed",
      lastRunCounts: { processed: 1, failedUsers: 0, linePushFailed: 0 },
      lastSuccessAt: at("08:00:00"),
      lastFailureAt: at("09:00:00"),
      lastFailureCode: "crashed",
    };
    expect(await cronRow()).toEqual(crashed);
    // An older run that ends later does not take its place.
    await recordCronRun({ startedAt: at("07:00:00"), counts });
    expect(await cronRow()).toEqual(crashed);
  });
});
