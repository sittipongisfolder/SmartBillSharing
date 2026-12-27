// Records how each call to an outside service ended, and each run of the daily
// cron (#35, spec #12). A result is a success, a failure on our or the
// provider's side with a closed code, or nothing: a bad slip, an unreadable
// receipt or a LINE user who cannot be reached says nothing about the service.

import { after } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import { isDuplicateKeyError } from "@/lib/validation";
import ServiceHealth, { type CronCounts, type CronResult, type FailureCode, type IServiceHealth, type ServiceKey } from "@/models/serviceHealth";

export type OutsideService = Exclude<ServiceKey, "daily-cron">;
export type ServiceFailure = { ok: false; code: Exclude<FailureCode, "crashed">; status?: number };
export type ServiceOutcome = { ok: true } | ServiceFailure;

// ---------- What a failure is ----------

/**
 * Whether an HTTP status is about our account with the provider or the provider
 * itself (bad key, too many calls, down), and which. Null for every other
 * status: then it is about what was sent.
 */
export function classifyHttpFailure(status: number): ServiceFailure["code"] | null {
  if (status >= 500) return "provider_error";
  if (status === 429) return "limit_reached";
  if (status === 401 || status === 403) return "key_rejected";
  return null;
}

/** An answer that was not a success; null when it is about what was sent. */
export function httpFailure(status: number): ServiceFailure | null {
  const code = classifyHttpFailure(status);
  return code && { ok: false, code, status };
}

// SlipOK's own codes that are about our account or SlipOK itself. It may send
// them with HTTP 400 or inside a 200, where the status alone would hide them.
// Its other codes (1000, 1005 to 1008, 1010 to 1014) are about the slip.
// Source: slipok.com/api-documentation/error-status-code/.
const SLIPOK_FAILURES: Record<number, ServiceFailure["code"]> = {
  1001: "key_rejected", // branch not found
  1002: "key_rejected", // wrong authorization header
  1003: "limit_reached", // package expired
  1004: "limit_reached", // package past its quota
  1009: "provider_error", // bank data out for a while
};

/** httpFailure for an answer of SlipOK: its own code first, then the shared rule. */
/** SlipOK's own code in an answer; NaN when there is none. */
export function slipOkCode(body: unknown): number {
  const answer = body as { code?: unknown; data?: { code?: unknown } | null } | null | undefined;
  return Number(answer?.code ?? answer?.data?.code ?? NaN);
}

export function slipOkFailure(status: number, body: unknown): ServiceFailure | null {
  const code = SLIPOK_FAILURES[slipOkCode(body)];
  if (!code) return httpFailure(status);
  return status >= 400 ? { ok: false, code, status } : { ok: false, code };
}

const TIMEOUT_CODES = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

/** A call that ended without an answer. */
export function thrownFailure(error: unknown): ServiceFailure {
  const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } | null } | null | undefined;
  const timedOut =
    e?.name === "AbortError" || e?.name === "TimeoutError" ||
    [e?.code, e?.cause?.code].some((code) => typeof code === "string" && TIMEOUT_CODES.has(code));
  return { ok: false, code: timedOut ? "timeout" : "unreachable" };
}

export const NOT_CONFIGURED: ServiceFailure = { ok: false, code: "not_configured" };

// ---------- What an Admin reads ----------

/** The last three are the daily cron's only. */
export type ServiceState = "ok" | "failing" | "never_called" | "not_configured" | "late" | "with_errors" | "unknown";

/** One service in the answer of GET /api/admin/service-health; times are ISO text. */
export type ServiceStatus = {
  key: OutsideService;
  state: ServiceState;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  failureCode: FailureCode | null;
  failureStatus: number | null;
  quota: IServiceHealth["quota"] | null;
  quotaCheckedAt: string | null;
};
export type CronHealth = {
  key: "daily-cron";
  state: ServiceState;
  /** Apart from the state: a cron whose secret is gone is not configured and, a day later, late too. */
  late: boolean;
  lastRunAt: string | null;
  lastRunResult: CronResult | null;
  lastRunCounts: CronCounts | null;
};
export type HealthAnswer = { services: ServiceStatus[]; cron: CronHealth };

const CRON_LATE_MS = 26 * 60 * 60 * 1000;

/** The cron runs once a day: 26 hours without a run is late. One that never ran has no time to be late from. */
export function isCronLate(doc: IServiceHealth | null, now: Date): boolean {
  return !!doc?.lastRunAt && now.getTime() - doc.lastRunAt.getTime() >= CRON_LATE_MS;
}

/**
 * The state from the stored row, whether the key is set now, and the clock.
 * The environment of now wins over the row: a missing key is "not_configured"
 * whatever is stored. Once the key is there, a stored "not_configured" is no
 * failure, but a success from before it proves nothing about the new key: the
 * service counts as never called until the next call.
 */
export function deriveState(doc: IServiceHealth | null, configured: boolean, now: Date): ServiceState {
  if (!configured) return "not_configured";
  if (doc?._id === "daily-cron") {
    if (!doc.lastRunAt) return "never_called";
    if (isCronLate(doc, now)) return "late";
    if (doc.lastRunResult === "crashed") return "failing";
    return doc.lastRunResult === "ok" || doc.lastRunResult === "with_errors" ? doc.lastRunResult : "unknown";
  }
  const { lastSuccessAt, lastFailureAt, lastFailureCode } = doc ?? {};
  // Both at the same time: the failure counts. The next success clears it.
  if (lastFailureAt && (!lastSuccessAt || lastFailureAt >= lastSuccessAt)) {
    return lastFailureCode === "not_configured" ? "never_called" : "failing";
  }
  return lastSuccessAt ? "ok" : "never_called";
}

// ---------- Writing it down ----------

// Long enough for a new connection, short enough not to keep a function alive.
const WRITE_LIMIT_MS = 2_000;

/**
 * Records how a call ended. Returns at once and never throws: the write begins
 * here and nobody waits for it, so it cannot hold up a payment or a scan. Null
 * records nothing.
 */
export function recordServiceResult(service: OutsideService, outcome: ServiceOutcome | null, at = new Date()): void {
  if (!outcome) return;
  const writing = save(service, [outcome.ok ? newest("lastSuccessAt", at) : failedAt(at, outcome.code, outcome.status)]);
  try {
    // Keeps the function alive until the write ends. The promise, not a
    // function: `after` runs a function only once the response has closed, and
    // that never comes when the person left before the provider answered.
    after(writing);
  } catch {
    // Outside a request (a script, a test) nothing freezes the process.
  }
}

/** Runs an upload to Cloudinary and records how it ended; the caller gets the same result or error. */
export async function recordUpload<T>(upload: () => Promise<T>): Promise<T> {
  try {
    const result = await upload();
    recordServiceResult("cloudinary", { ok: true });
    return result;
  } catch (error) {
    recordServiceResult("cloudinary", uploadFailure(error));
    throw error;
  }
}

function uploadFailure(error: unknown): ServiceFailure | null {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) return NOT_CONFIGURED;
  const e = error as { http_code?: unknown; name?: unknown } | null | undefined;
  // The library gives its own time limit the number 499, which no server sent.
  if (typeof e?.http_code !== "number" || e.name === "TimeoutError") return thrownFailure(error);
  return cloudinaryFailure(e.http_code);
}

/** The shared rule, and 420: Cloudinary's own number for its rate limit (known, not looked up in its documents). */
export const cloudinaryFailure = (status: number): ServiceFailure | null =>
  status === 420 ? { ok: false, code: "limit_reached", status } : httpFailure(status);

/**
 * Records a run of the daily cron. Awaited, unlike a service's result: no
 * person waits for the cron, and a crashed run must be written before it throws.
 */
export async function recordCronRun(run: { startedAt: Date; counts: CronCounts; crashed?: boolean }): Promise<void> {
  const { startedAt, counts, crashed = false } = run;
  const result = crashed ? "crashed" : counts.failedUsers > 0 ? "with_errors" : "ok";
  const stages = [newest("lastRunAt", startedAt, { lastRunResult: result, lastRunCounts: { ...counts } })];
  if (result === "ok") stages.push(newest("lastSuccessAt", startedAt));
  if (result === "crashed") stages.push(failedAt(startedAt, "crashed"));
  await save("daily-cron", stages);
}

/**
 * Stores a quota figure and when it was read. Neither a success nor a failure
 * of the service: the state speaks of real use only. Awaited, because the Admin
 * who asked waits for the answer anyway.
 */
export async function recordQuota(service: OutsideService, quota: NonNullable<IServiceHealth["quota"]>, at: Date): Promise<void> {
  await save(service, [newest("quotaCheckedAt", at, { quota })]);
}

type SetStage = { $set: Record<string, unknown> };
type TimeField = "lastSuccessAt" | "lastFailureAt" | "lastRunAt" | "quotaCheckedAt";

/**
 * Sets a time and the fields that belong to it, only when it is newer than the
 * stored one. The comparison is part of the write, so results that arrive in
 * the wrong order still leave the newest.
 */
function newest(field: TimeField, at: Date, fields: Partial<Record<keyof IServiceHealth, unknown>> = {}): SetStage {
  const isNewer = { $gt: [at, { $ifNull: [`$${field}`, new Date(0)] }] };
  const set = Object.entries({ [field]: at, ...fields }).map(([name, value]) => [name, { $cond: [isNewer, value, `$${name}`] }]);
  return { $set: Object.fromEntries(set) };
}

const failedAt = (at: Date, code: FailureCode, status?: number) =>
  newest("lastFailureAt", at, { lastFailureCode: code, lastFailureStatus: status ?? "$$REMOVE" });

/** Never throws and never takes longer than the limit. */
async function save(service: ServiceKey, stages: SetStage[]): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(), { name: "TimeoutError" })), WRITE_LIMIT_MS);
  });
  try {
    await Promise.race([upsert(service, stages), limit]);
  } catch (error) {
    // The name only: a database error's text can hold an address.
    console.error("Service status write failed:", service, error instanceof Error ? error.name : "unknown");
  } finally {
    clearTimeout(timer);
  }
}

async function upsert(service: ServiceKey, stages: SetStage[]): Promise<void> {
  await connectMongoDB();
  const write = () => ServiceHealth.updateOne({ _id: service }, stages, { upsert: true, updatePipeline: true });
  try {
    await write();
  } catch (error) {
    // Two first results at once: both try to insert, one loses. The row is there now.
    if (!isDuplicateKeyError(error)) throw error;
    await write();
  }
}
