import { Writable } from "node:stream";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Seam 2 of spec #12 (ticket #35): every place that calls an outside service,
// through its real route or helper, against a real MongoDB. Only the session,
// the notices and the providers are stood in for. Each provider case checks the
// status row and what the caller answers, which this ticket must not change.
const { getServerSession, upload } = vi.hoisted(() => ({ getServerSession: vi.fn(), upload: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: later }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { upload_stream: upload } } }));
vi.mock("@/lib/notify", () => ({
  notifyBillClosed: vi.fn(async () => undefined),
  notifyBillStatusChanged: vi.fn(async () => undefined),
  notifyGuestPaidToOwner: vi.fn(async () => undefined),
}));

import NotificationSettings from "@/models/notificationSettings";
import Notification from "@/models/notification";
import ServiceHealth from "@/models/serviceHealth";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { later, leftForLater, runAfterAnswer } from "@/test/afterAnswer";
import * as t from "@/test/payAgain";
import { pushText } from "@/lib/line";
import { uploadBillReceiptBuffer, uploadSlipBuffer } from "@/lib/cloudinary";
import { POST as slipCheck } from "@/app/api/bills/[billId]/slip-check/route";
import { POST as scan } from "@/app/api/ocr/route";
import { POST as uploadReceipt } from "@/app/api/ocr/upload-receipt/route";
import { GET as cron } from "@/app/api/cron/daily-unpaid-summary/route";

// Said by the providers in these tests; must reach neither the row nor a new log.
const SAID = "provider-text-0812345678";
const KEYS = {
  SLIPOK_BRANCH_ID: "branch-secret",
  SLIPOK_API_KEY: "slipok-secret",
  TYPHOON_API_KEY: "typhoon-secret",
  LINE_CHANNEL_ACCESS_TOKEN: "line-secret",
  CLOUDINARY_CLOUD_NAME: "demo",
  CLOUDINARY_API_KEY: "cloudinary-key",
  CLOUDINARY_API_SECRET: "cloudinary-secret",
  CRON_SECRET: "cron-secret",
};

const rows = () => mongoose.connection.db!.collection("servicehealths").find().toArray();
const failure = (_id: string, lastFailureCode: string, lastFailureStatus?: number) => [
  { _id, lastFailureAt: expect.any(Date), lastFailureCode, ...(lastFailureStatus ? { lastFailureStatus } : {}) },
];
const success = (_id: string) => [{ _id, lastSuccessAt: expect.any(Date) }];
const dropped = () => Promise.reject(new TypeError(`fetch failed ${SAID}`, { cause: { code: "ECONNRESET" } }));
const timedOut = () => Promise.reject(Object.assign(new Error(SAID), { name: "AbortError" }));

let fetchMock: ReturnType<typeof vi.fn>;
let errorLog: ReturnType<typeof vi.spyOn>;
const statusLogs = () => errorLog.mock.calls.filter((c: unknown[]) => c[0] === "Service status write failed:");

type CloudAnswer = { error?: unknown; result?: object };
const cloudAnswers = ({ error, result }: CloudAnswer) =>
  upload.mockImplementation((_opts: object, done: (e?: unknown, r?: object) => void) =>
    new Writable({ write: (_c, _e, next) => next(), final: (next) => { done(error, result); next(); } }));
const STORED = { secure_url: "https://res.cloudinary.com/demo/a.jpg", public_id: "a" };

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  await clearTestMongo();
  for (const [name, value] of Object.entries(KEYS)) vi.stubEnv(name, value);
  vi.stubEnv("OPENTYPHOON_API_KEY", undefined);
  vi.stubEnv("TYPHOON_OCR_API_KEY", undefined);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  getServerSession.mockResolvedValue(t.sessionOf(t.ann));
  cloudAnswers({ result: STORED });
});
afterEach(async () => {
  await runAfterAnswer();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The answer comes well before a status write is given up (2 s). */
async function quickly<T>(run: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  const answer = await run();
  expect(Date.now() - startedAt).toBeLessThan(1_500);
  return answer;
}

/** No provider text, key or address in the stored rows. */
async function expectNoLeak() {
  const stored = JSON.stringify(await rows());
  for (const text of [SAID, "http", "secret", ...Object.values(KEYS)]) expect(stored).not.toContain(text);
}

describe("SlipOK", () => {
  const DOWN = "ระบบตรวจสลิปขัดข้องชั่วคราว สลิปของคุณยังไม่ถูกใช้ กรุณาลองใหม่ในอีกสักครู่";
  const BAD_SLIP = "ตรวจสลิปไม่ผ่าน กรุณาตรวจว่าเป็นสลิปโอนเงินที่เห็น QR ชัด หรือรอสักครู่ให้ธนาคารยืนยันรายการแล้วลองใหม่";
  const good = { success: true, data: { success: true, transRef: "R1", transTimestamp: new Date().toISOString(), amount: 100, receiver: { proxy: { value: "081-xxx-5678" } } } };
  const refusal = (code?: number) => ({ code, message: SAID });

  beforeEach(async () => {
    await t.seedPeople();
    await t.storeBill([t.row.olive(), t.row.ann()]);
  });
  const send = async () => {
    const res = await slipCheck(t.slipRequest(), t.params);
    return { status: res.status, message: ((await res.json()) as { message: string }).message };
  };

  it("a slip that pays records a success, for SlipOK and for the picture's upload", async () => {
    fetchMock.mockResolvedValue(Response.json(good));
    expect((await send()).status).toBe(200);
    await runAfterAnswer();
    expect((await rows()).sort((a, b) => String(a._id).localeCompare(String(b._id)))).toEqual([...success("cloudinary"), ...success("slipok")]);
  });

  // [HTTP status, SlipOK's code, the closed code, what the person is told today]
  const ours: Array<[number, number | undefined, string, number]> = [
    [401, 1002, "key_rejected", 502],
    [403, undefined, "key_rejected", 502],
    [403, 1012, "key_rejected", 502],
    [429, undefined, "limit_reached", 502],
    [500, undefined, "provider_error", 502],
    [503, undefined, "provider_error", 502],
    // Nothing is wrong with the slip here, whatever the HTTP status (#130).
    [400, 1001, "key_rejected", 502],
    [400, 1002, "key_rejected", 502],
    [400, 1003, "limit_reached", 502],
    [400, 1004, "limit_reached", 502],
    [400, 1009, "provider_error", 502],
  ];
  it.each(ours)("HTTP %i with code %s is %s; the person gets %i", async (status, code, want, answered) => {
    fetchMock.mockResolvedValue(Response.json(refusal(code), { status }));
    expect(await send()).toEqual({ status: answered, message: DOWN });
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("slipok", want, status));
    expect((await t.storedRow("ann")).paymentStatus).toBe("unpaid");
    await expectNoLeak();
  });

  it.each([[1003, "limit_reached"], [1004, "limit_reached"]])("code %i inside a 200 is %s, with no status", async (code, want) => {
    fetchMock.mockResolvedValue(Response.json({ success: false, ...refusal(code) }));
    expect(await send()).toEqual({ status: 502, message: DOWN });
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("slipok", want));
  });

  it.each([400, 200])("a bank that needs some minutes (1010, HTTP %i): the person is told to send the same slip later", async (status) => {
    fetchMock.mockResolvedValue(Response.json({ success: false, ...refusal(1010) }, { status }));
    expect(await send()).toEqual({ status: 400, message: "ธนาคารยังไม่ยืนยันรายการนี้ กรุณารอสักครู่แล้วส่งสลิปเดิมอีกครั้ง" });
    expect(leftForLater()).toBe(0);
  });

  it("gives SlipOK 25 s, also for the answer's body", async () => {
    const limit = vi.spyOn(AbortSignal, "timeout");
    const late = new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"succ')); c.error(new DOMException("late", "TimeoutError")); } });
    fetchMock.mockResolvedValue(new Response(late));
    expect(await send()).toEqual({ status: 502, message: DOWN });
    expect(limit).toHaveBeenCalledWith(25_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(limit.mock.results[0].value);
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("slipok", "timeout"));
  });

  it.each([1000, 1005, 1006, 1007, 1008, 1011, 1012, 1013, 1014])("a slip refused with code %i writes nothing", async (code) => {
    fetchMock.mockResolvedValue(Response.json(refusal(code), { status: 400 }));
    expect(await send()).toEqual({ status: 400, message: BAD_SLIP });
    expect(leftForLater()).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it.each<[string, () => Response]>([
    ["a 200 that says the slip is bad", () => Response.json({ success: true, data: { success: false, message: SAID } })],
    ["a 400 that is not JSON", () => new Response(SAID, { status: 400 })],
    ["a 200 that is not JSON", () => new Response(SAID)],
  ])("%s writes nothing", async (_name, answer) => {
    fetchMock.mockResolvedValue(answer());
    expect((await send()).status).toBe(400);
    expect(leftForLater()).toBe(0);
  });

  it("a 502 that is not JSON is provider_error", async () => {
    fetchMock.mockResolvedValue(new Response(SAID, { status: 502 }));
    expect(await send()).toEqual({ status: 502, message: DOWN });
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("slipok", "provider_error", 502));
  });

  it("an answer cut off half way is unreachable; the person is told what they were before", async () => {
    const cut = new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"succ')); c.error(new TypeError("terminated")); } });
    fetchMock.mockResolvedValue(new Response(cut));
    expect((await send()).status).toBe(400);
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("slipok", "unreachable"));
  });

  it.each([["dropped", dropped, "unreachable"], ["out of time", timedOut, "timeout"]])("a call %s", async (_name, call, want) => {
    fetchMock.mockImplementation(call);
    expect(await send()).toEqual({ status: 502, message: DOWN });
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("slipok", want));
    await expectNoLeak();
  });

  it.each(["SLIPOK_BRANCH_ID", "SLIPOK_API_KEY"])("without %s: not_configured", async (name) => {
    vi.stubEnv(name, "");
    expect(await send()).toEqual({ status: 502, message: DOWN });
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("slipok", "not_configured"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, () => never]>([
    ["throws", () => { throw new Error(SAID); }],
    ["is refused", () => Promise.reject(new Error(SAID)) as never],
    ["never ends", () => new Promise(() => {}) as never],
  ])("a status write that %s leaves the payment as it is", async (_name, write) => {
    vi.spyOn(ServiceHealth, "updateOne").mockImplementation(write);
    fetchMock.mockResolvedValue(Response.json(good));
    expect(await quickly(send).then((r) => r.status)).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    await runAfterAnswer();
    expect(statusLogs()).toHaveLength(2);
    expect(JSON.stringify(statusLogs())).not.toContain(SAID);
  });
});

describe("Typhoon", () => {
  const FAILED = "สแกนใบเสร็จไม่สำเร็จ กรุณาลองอีกครั้ง หรือกรอกรายการเอง";
  const RECEIPT = "Shop\n1  Fried Rice  50.00\nGrand Total 50.00";
  const said = (content: unknown) => Response.json({ choices: [{ message: { content } }] });
  const send = async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1])], "r.jpg", { type: "image/jpeg" }));
    const res = await scan(new Request("http://localhost/api/ocr", { method: "POST", body: form }));
    return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string } };
  };

  it("a scan records a success", async () => {
    // Without a total to add up to, the text model is asked too.
    fetchMock.mockImplementation(async () => said(RECEIPT.replace("\nGrand Total 50.00", "")));
    expect((await send()).status).toBe(200);
    expect(leftForLater()).toBe(2); // one write for each of the two calls
    await runAfterAnswer();
    expect(await rows()).toEqual(success("typhoon"));
  });

  it.each([[401, "key_rejected"], [403, "key_rejected"], [429, "limit_reached"], [500, "provider_error"], [504, "provider_error"]])(
    "HTTP %i is %s",
    async (status, want) => {
      fetchMock.mockImplementation(async () => Response.json({ error: { message: SAID } }, { status }));
      expect(await send()).toEqual({ status, body: { ok: false, error: FAILED } });
      await runAfterAnswer();
      expect(await rows()).toEqual(failure("typhoon", want, status));
      await expectNoLeak();
    },
  );

  it.each([["dropped", dropped, "unreachable", 500], ["out of time", timedOut, "timeout", 504]] as const)("a call %s", async (_name, call, want, status) => {
    fetchMock.mockImplementation(call);
    expect(await send()).toEqual({ status, body: { ok: false, error: FAILED } });
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("typhoon", want));
    await expectNoLeak();
  });

  it.each<[string, () => Response, number]>([
    ["refused as a bad picture (400)", () => Response.json({ error: { message: SAID } }, { status: 400 }), 400],
    ["too large (413)", () => new Response(SAID, { status: 413 }), 413],
    ["answered with no text", () => said("  "), 422],
  ])("an unreadable receipt, %s, writes nothing", async (_name, answer, status) => {
    fetchMock.mockImplementation(async () => answer());
    expect((await send()).status).toBe(status);
    expect(leftForLater()).toBe(0);
  });

  it("a 200 that is an error, not an answer, is no success", async () => {
    fetchMock.mockImplementation(async () => Response.json({ error: { message: SAID } }));
    await send();
    expect(leftForLater()).toBe(0);
  });

  it("no key: not_configured", async () => {
    vi.stubEnv("TYPHOON_API_KEY", "");
    expect(await send()).toEqual({ status: 500, body: { ok: false, error: "ระบบสแกนใบเสร็จยังไม่พร้อมใช้งาน" } });
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("typhoon", "not_configured"));
  });

  it("a status write that never ends does not hold the scan up", async () => {
    vi.spyOn(ServiceHealth, "updateOne").mockReturnValue(new Promise(() => {}) as never);
    fetchMock.mockImplementation(async () => said(RECEIPT));
    expect((await quickly(send)).status).toBe(200);
    expect(ServiceHealth.updateOne).toHaveBeenCalled();
  });
});

describe("LINE", () => {
  const push = () => pushText("U-someone", "hello");

  it("a message sent records a success", async () => {
    fetchMock.mockResolvedValue(Response.json({}));
    await expect(push()).resolves.toBeUndefined();
    await runAfterAnswer();
    expect(await rows()).toEqual(success("line"));
  });

  it.each([[401, "key_rejected"], [403, "key_rejected"], [429, "limit_reached"], [500, "provider_error"]])("HTTP %i is %s", async (status, want) => {
    fetchMock.mockResolvedValue(new Response(SAID, { status }));
    await expect(push()).rejects.toThrow(`LINE API error ${status}: ${SAID}`);
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("line", want, status));
    await expectNoLeak();
  });

  it.each([400, 404, 409, 413])("HTTP %i writes nothing", async (status) => {
    fetchMock.mockResolvedValue(new Response(SAID, { status }));
    await expect(push()).rejects.toThrow(`LINE API error ${status}: ${SAID}`);
    expect(leftForLater()).toBe(0);
  });

  it.each([["dropped", dropped, "unreachable"], ["out of time", timedOut, "timeout"]])("a call %s throws the same error", async (_name, call, want) => {
    fetchMock.mockImplementation(call);
    await expect(push()).rejects.toThrow(SAID);
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("line", want));
    await expectNoLeak();
  });

  it("gives each message 10 s", async () => {
    const limit = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValue(Response.json({}));
    await push();
    expect(limit).toHaveBeenCalledWith(10_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(limit.mock.results[0].value);
  });

  it("no token: not_configured", async () => {
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "");
    await expect(push()).rejects.toThrow("Missing LINE_CHANNEL_ACCESS_TOKEN");
    await runAfterAnswer();
    expect(await rows()).toEqual(failure("line", "not_configured"));
  });
});

describe("Cloudinary", () => {
  const uploads: Array<[string, () => Promise<unknown>]> = [
    ["uploadBillReceiptBuffer", () => uploadBillReceiptBuffer(Buffer.from("x"))],
    ["uploadSlipBuffer", () => uploadSlipBuffer(Buffer.from("x"))],
  ];
  // The library's own error shapes (node_modules/cloudinary/lib/uploader.js).
  const cases: Array<[string, unknown, object[]]> = [
    ["401", { message: SAID, http_code: 401 }, failure("cloudinary", "key_rejected", 401)],
    ["403", { message: SAID, http_code: 403 }, failure("cloudinary", "key_rejected", 403)],
    ["429", { message: SAID, http_code: 429 }, failure("cloudinary", "limit_reached", 429)],
    ["420, its rate limit", { message: SAID, http_code: 420 }, failure("cloudinary", "limit_reached", 420)],
    ["500", { message: SAID, http_code: 500 }, failure("cloudinary", "provider_error", 500)],
    // 499 is the library's own number for its time limit, not an answer.
    ["its time limit", { message: "Request Timeout", http_code: 499, name: "TimeoutError" }, failure("cloudinary", "timeout")],
    ["a dropped line", Object.assign(new Error(SAID), { code: "ECONNRESET" }), failure("cloudinary", "unreachable")],
    ["a bad picture (400)", { message: SAID, http_code: 400 }, []],
  ];

  describe.each(uploads)("%s", (_name, run) => {
    it("records a success", async () => {
      await expect(run()).resolves.toEqual(STORED);
      await runAfterAnswer();
      expect(await rows()).toEqual(success("cloudinary"));
    });

    it.each(cases)("%s", async (_case, error, want) => {
      cloudAnswers({ error });
      await expect(run()).rejects.toBe(error);
      await runAfterAnswer();
      expect(await rows()).toEqual(want);
      await expectNoLeak();
    });

    it.each(["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"])("without %s", async (name) => {
      vi.stubEnv(name, "");
      // What the library does without its keys: it throws before any call.
      upload.mockImplementation(() => { throw new Error("Must supply api_key"); });
      await expect(run()).rejects.toThrow("Must supply api_key");
      await runAfterAnswer();
      expect(await rows()).toEqual(failure("cloudinary", "not_configured"));
    });
  });

  it("the slip check's own upload records a failure, and the person still gets the 500", async () => {
    await t.seedPeople();
    await t.storeBill([t.row.olive(), t.row.ann()]);
    fetchMock.mockResolvedValue(Response.json({ success: true, data: { success: true, transRef: "R1", transTimestamp: new Date().toISOString(), amount: 100, receiver: { proxy: { value: "081-xxx-5678" } } } }));
    cloudAnswers({ error: { message: SAID, http_code: 500 } });
    expect((await slipCheck(t.slipRequest(), t.params)).status).toBe(500);
    await runAfterAnswer();
    expect(await rows()).toEqual(expect.arrayContaining([...failure("cloudinary", "provider_error", 500), ...success("slipok")]));
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: undefined });
  });

  it("a status write that never ends does not hold the receipt's upload up", async () => {
    vi.spyOn(ServiceHealth, "updateOne").mockReturnValue(new Promise(() => {}) as never);
    const { NextRequest } = await import("next/server");
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1])], "r.jpg", { type: "image/jpeg" }));
    const res = await quickly(() => uploadReceipt(new NextRequest("http://localhost/x", { method: "POST", body: form })));
    expect(await res.json()).toEqual({ ok: true, url: STORED.secure_url, publicId: STORED.public_id });
    expect(ServiceHealth.updateOne).toHaveBeenCalled();
  });
});

describe("the daily cron", () => {
  const run = (secret = KEYS.CRON_SECRET) =>
    cron(new Request("http://localhost/api/cron/daily-unpaid-summary", { headers: { authorization: `Bearer ${secret}` } }));
  const cronRow = async () => (await rows()).find((r) => String(r._id) === "daily-cron");
  /** Ann and Bob owe 100 each and are linked to LINE. */
  async function seed() {
    await t.seedPeople();
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    for (const userId of [t.ann, t.bob]) {
      await t.db().collection("users").updateOne({ _id: userId }, { $set: { line: { userId: `U-${userId}` }, lineNotifyEnabled: true } });
      await t.db().collection("notificationsettings").insertOne({ userId, dailySummaryEnabled: true });
    }
  }
  beforeEach(seed);

  it("records the run, ok, with its counts", async () => {
    fetchMock.mockImplementation(async () => Response.json({}));
    const before = Date.now();
    const res = await run();
    expect(await res.json()).toMatchObject({ ok: true, processed: 2, failedUsers: 0, linePushFailed: 0, lineDelivered: 2 });
    const row = await cronRow();
    expect(row).toMatchObject({ lastRunResult: "ok", lastRunCounts: { processed: 2, failedUsers: 0, linePushFailed: 0 } });
    expect(row!.lastRunAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(row!.lastRunAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("one message LINE refuses: counted, the run is ok, and LINE itself is not failing", async () => {
    fetchMock.mockResolvedValueOnce(new Response(SAID, { status: 400 })).mockImplementation(async () => Response.json({}));
    expect(await (await run()).json()).toMatchObject({ processed: 2, linePushFailed: 1 });
    await runAfterAnswer();
    expect(await cronRow()).toMatchObject({ lastRunResult: "ok", lastRunCounts: { processed: 2, failedUsers: 0, linePushFailed: 1 } });
    expect((await rows()).find((r) => String(r._id) === "line")).not.toHaveProperty("lastFailureAt");
    await expectNoLeak();
  });

  it("one user who fails: with_errors", async () => {
    fetchMock.mockImplementation(async () => Response.json({}));
    vi.spyOn(Notification, "create").mockRejectedValueOnce(new Error(SAID));
    expect(await (await run()).json()).toMatchObject({ processed: 1, failedUsers: 1 });
    expect(await cronRow()).toMatchObject({ lastRunResult: "with_errors", lastRunCounts: { processed: 1, failedUsers: 1, linePushFailed: 0 } });
  });

  // The first user is done when the list breaks off.
  function breakHalfWay(error: Error) {
    fetchMock.mockImplementation(async () => Response.json({}));
    const list = function* () {
      yield { userId: t.ann, dailySummaryEnabled: true };
      throw error;
    };
    vi.spyOn(NotificationSettings, "find").mockReturnValue({ select: () => ({ lean: async () => list() }) } as never);
  }

  it("a run that stops half way throws as before and records crashed with what was done", async () => {
    const error = new Error(SAID);
    breakHalfWay(error);
    await expect(run()).rejects.toBe(error);
    expect(await cronRow()).toMatchObject({
      lastRunAt: expect.any(Date), lastRunResult: "crashed", lastRunCounts: { processed: 1, failedUsers: 0, linePushFailed: 0 }, lastFailureCode: "crashed",
    });
    await expectNoLeak();
  });

  it("a status write that fails changes neither the answer nor the error", async () => {
    vi.spyOn(ServiceHealth, "updateOne").mockRejectedValue(new Error(SAID) as never);
    fetchMock.mockImplementation(async () => Response.json({}));
    expect(await (await run()).json()).toMatchObject({ ok: true, processed: 2 });
    const error = new Error("the run's own error");
    breakHalfWay(error);
    await expect(run()).rejects.toBe(error);
  });

  it("a status write that never ends holds the cron for 2 seconds at most", async () => {
    vi.spyOn(ServiceHealth, "updateOne").mockReturnValue(new Promise(() => {}) as never);
    fetchMock.mockImplementation(async () => Response.json({}));
    const startedAt = Date.now();
    expect((await run()).status).toBe(200);
    expect(Date.now() - startedAt).toBeLessThan(4_000);
  });

  it.each([["a wrong secret", "wrong", KEYS.CRON_SECRET], ["no secret set", "", ""]])("refused with 403 (%s): nothing is sent or recorded", async (_name, given, expected) => {
    vi.stubEnv("CRON_SECRET", expected);
    const res = await run(given);
    expect(res.status).toBe(403);
    await runAfterAnswer();
    expect(await rows()).toEqual([]);
    expect(await t.db().collection("notifications").countDocuments()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
