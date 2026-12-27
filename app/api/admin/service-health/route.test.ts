import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Seam 3 of spec #12 (ticket #36): the real route on a real MongoDB; only the
// session is stood in for. Who is refused is in ../non-admin.test.ts too, which
// finds every admin route on disk.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));

import ServiceHealth from "@/models/serviceHealth";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { GET } from "@/app/api/admin/service-health/route";

const KEYS = {
  SLIPOK_BRANCH_ID: "env-branch",
  SLIPOK_API_KEY: "env-slipok",
  TYPHOON_API_KEY: "env-typhoon",
  LINE_CHANNEL_ACCESS_TOKEN: "env-line",
  CLOUDINARY_CLOUD_NAME: "env-cloud",
  CLOUDINARY_API_KEY: "env-cloud-key",
  CLOUDINARY_API_SECRET: "env-cloud-secret",
  CRON_SECRET: "env-cron",
};
const SAID = "provider-text-0812345678";
const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
const seed = (...rows: object[]) => mongoose.connection.db!.collection("servicehealths").insertMany(rows as never);
const EMPTY = { lastSuccessAt: null, lastFailureAt: null, failureCode: null, failureStatus: null, quota: null, quotaCheckedAt: null };

let fetchMock: ReturnType<typeof vi.fn>;
beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  await clearTestMongo();
  for (const [name, value] of Object.entries(KEYS)) vi.stubEnv(name, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  getServerSession.mockResolvedValue({ user: { id: "a", role: "admin" } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function read() {
  const res = await GET();
  return { res, body: await res.json() };
}

describe("GET /api/admin/service-health", () => {
  it("nothing recorded: every service is there, never called, and so is the cron", async () => {
    const { res, body } = await read();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      ok: true,
      services: ["slipok", "typhoon", "line", "cloudinary"].map((key) => ({ key, state: "never_called", ...EMPTY })),
      cron: { key: "daily-cron", state: "never_called", late: false, lastRunAt: null, lastRunResult: null, lastRunCounts: null },
    });
  });

  it("each service with its own row, the quota figures too, and calls nobody", async () => {
    const [success, failure] = [ago(30), ago(3)];
    await seed(
      { _id: "slipok", lastSuccessAt: success, lastFailureAt: failure, lastFailureCode: "limit_reached", lastFailureStatus: 429 },
      { _id: "typhoon", lastSuccessAt: failure, lastFailureAt: success, lastFailureCode: "timeout" },
      { _id: "line", lastSuccessAt: failure, quota: { used: 120, limit: 200, unit: "messages" }, quotaCheckedAt: failure },
    );
    const { body } = await read();
    const [s, f] = [success.toISOString(), failure.toISOString()];
    expect(body.services).toEqual([
      { ...EMPTY, key: "slipok", state: "failing", lastSuccessAt: s, lastFailureAt: f, failureCode: "limit_reached", failureStatus: 429 },
      { ...EMPTY, key: "typhoon", state: "ok", lastSuccessAt: f, lastFailureAt: s, failureCode: "timeout" },
      { ...EMPTY, key: "line", state: "ok", lastSuccessAt: f, quota: { used: 120, limit: 200, unit: "messages" }, quotaCheckedAt: f },
      { ...EMPTY, key: "cloudinary", state: "never_called" },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the environment of now wins over the row, both ways", async () => {
    vi.stubEnv("SLIPOK_API_KEY", undefined);
    await seed(
      { _id: "slipok", lastSuccessAt: ago(1) },
      { _id: "typhoon", lastFailureAt: ago(1), lastFailureCode: "not_configured" },
    );
    const { body } = await read();
    expect(body.services[0]).toMatchObject({ key: "slipok", state: "not_configured" });
    expect(body.services[1]).toMatchObject({ key: "typhoon", state: "never_called", failureCode: "not_configured" });
  });

  it.each([
    [25, "ok", "ok", false],
    [27, "ok", "late", true],
    [1, "crashed", "failing", false],
    [1, "with_errors", "with_errors", false],
  ])("the cron %i h after a run that ended %s is %s", async (hours, lastRunResult, state, late) => {
    const lastRunAt = ago(hours);
    const lastRunCounts = { processed: 14, failedUsers: 2, linePushFailed: 1 };
    await seed({ _id: "daily-cron", lastRunAt, lastRunResult, lastRunCounts });
    expect((await read()).body.cron).toEqual({ key: "daily-cron", state, late, lastRunAt: lastRunAt.toISOString(), lastRunResult, lastRunCounts });
  });

  it("holds no env value, and nothing of a row beyond the named fields", async () => {
    await seed(
      { _id: "slipok", lastFailureAt: ago(1), lastFailureCode: "provider_error", message: SAID, quota: { used: 1, note: SAID } },
      { _id: "daily-cron", lastRunAt: ago(1), lastRunResult: "ok", lastRunCounts: { processed: 1, failedUsers: 0, linePushFailed: 0, who: SAID }, error: SAID },
      { _id: "other", message: SAID },
    );
    const text = JSON.stringify((await read()).body);
    expect(text).toContain("provider_error");
    for (const secret of [SAID, ...Object.values(KEYS)]) expect(text).not.toContain(secret);
  });

  it.each([
    ["a User", { user: { id: "u", role: "user" } }, 403],
    ["nobody", null, 401],
  ])("refuses %s before it reads anything", async (_who, session, status) => {
    const find = vi.spyOn(ServiceHealth, "find");
    getServerSession.mockResolvedValue(session);
    const { res, body } = await read();
    expect(res.status).toBe(status);
    expect(body).toEqual({ ok: false, error: expect.stringMatching(/[ก-๙]/) });
    expect(find).not.toHaveBeenCalled();
  });

  it("a read that fails answers in Thai, without the database's words, and logs only the name", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(ServiceHealth, "find").mockImplementation(() => {
      throw new Error("mongodb://user:password@host");
    });
    const { res, body } = await read();
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({ ok: false, error: "อ่านสถานะบริการไม่ได้ กรุณาลองอีกครั้ง" });
    expect(log.mock.calls).toEqual([["Service status read failed:", "Error"]]);
  });
});
