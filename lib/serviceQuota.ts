// Reads what is left of each provider's quota when an Admin asks for it (#37,
// spec #12). Only endpoints that the provider documents as reads are called:
// none of them checks a slip, stores a picture or sends a message. Typhoon has
// no such endpoint.

import { LINE_API } from "@/lib/line";
import { serviceConfig } from "@/lib/serviceConfig";
import { cloudinaryFailure, httpFailure, NOT_CONFIGURED, recordQuota, slipOkFailure, thrownFailure, type ServiceFailure } from "@/lib/serviceHealth";

/**
 * What the figures count. A `limit` that is missing: the provider names none.
 * - messages (LINE): `used` this month, of `limit`.
 * - slips (SlipOK): `remaining` in the package; `used` is only what went beyond it.
 * - credits (Cloudinary): `used` of `limit`, with decimals.
 */
export type Quota =
  | { unit: "messages" | "credits"; used: number; limit?: number }
  | { unit: "slips"; remaining: number; used: number };

export type QuotaService = "slipok" | "line" | "cloudinary";

/** unreadable: an answer that holds no figure we can trust. */
export type QuotaFailureCode = ServiceFailure["code"] | "unreadable";

export type QuotaCheck =
  | { key: QuotaService; ok: true; quota: Quota; quotaCheckedAt: string }
  | { key: QuotaService; ok: false; failureCode: QuotaFailureCode; failureStatus: number | null };

const LIMIT_MS = 4_000;

/** Holds the closed code and the status only, never the provider's words. */
class QuotaError extends Error {
  constructor(readonly code: QuotaFailureCode, readonly status?: number) {
    super(code);
  }
}

type Failure = (status: number, body: unknown) => ServiceFailure | null;

/** A GET that gives the answer's JSON, or undefined when it is not JSON. */
async function read(url: string, headers: Record<string, string>, signal: AbortSignal, failure: Failure = httpFailure): Promise<unknown> {
  // redirect: another address must not be given the key.
  const res = await fetch(url, { method: "GET", headers, signal, cache: "no-store", redirect: "manual" });
  const body: unknown = await res.json().catch((error: unknown) => {
    if (!res.ok || (error as Error | null)?.name === "SyntaxError") return undefined;
    throw error;
  });
  const failed = failure(res.status, body);
  if (failed) throw new QuotaError(failed.code, failed.status);
  if (!res.ok) throw new QuotaError("unreadable", res.status);
  return body;
}

// Far above any real quota; beyond it the answer is taken for a mistake.
const MAX = 1_000_000_000;

function amount(value: unknown): number {
  if (typeof value !== "number" || !(value >= 0 && value <= MAX)) throw new QuotaError("unreadable");
  return value;
}

/** A plausible figure below zero as 0; anything else as it is, for `amount` to judge. */
const notBelowZero = (value: unknown) => (typeof value === "number" && value < 0 && value >= -MAX ? 0 : value);

function count(value: unknown): number {
  if (!Number.isInteger(value)) throw new QuotaError("unreadable");
  return amount(value);
}

/** The field names of an answer and their types, two levels deep, without any value. */
function shapeOf(body: unknown, depth = 2): unknown {
  if (body === null) return "null";
  if (Array.isArray(body)) return "array";
  if (typeof body === "number") return body < 0 ? "negative number" : body > MAX ? "huge number" : "number";
  if (typeof body !== "object") return typeof body;
  if (depth === 0) return "object";
  return Object.fromEntries(Object.entries(body).slice(0, 40).map(([key, value]) => [key, shapeOf(value, depth - 1)]));
}

const READERS: Record<QuotaService, (signal: AbortSignal) => Promise<Quota>> = {
  async slipok(signal) {
    const url = `https://api.slipok.com/api/line/apikey/${encodeURIComponent(process.env.SLIPOK_BRANCH_ID!)}/quota`;
    const body = (await read(url, { "x-authorization": process.env.SLIPOK_API_KEY! }, signal, slipOkFailure)) as
      | { success?: unknown; data?: { quota?: unknown; overQuota?: unknown } | null }
      | null
      | undefined;
    if (body?.success !== true) throw new QuotaError("unreadable");
    return { remaining: count(body.data?.quota), used: count(body.data?.overQuota), unit: "slips" };
  },

  async line(signal) {
    const headers = { Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}` };
    // Both or nothing: one without the other would leave a figure to guess.
    const [quota, consumption] = (await Promise.all([
      read(`${LINE_API}/message/quota`, headers, signal),
      read(`${LINE_API}/message/quota/consumption`, headers, signal),
    ])) as [{ type?: unknown; value?: unknown } | null | undefined, { totalUsage?: unknown } | null | undefined];
    const used = count(consumption?.totalUsage);
    if (quota?.type === "none") return { used, unit: "messages" };
    if (quota?.type !== "limited") throw new QuotaError("unreadable");
    return { used, limit: count(quota.value), unit: "messages" };
  },

  // Not the library's api.usage(): its time limit does not end the call, and its
  // error object holds the key and the secret.
  async cloudinary(signal) {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
    const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME!)}/usage`;
    const basic = Buffer.from(`${CLOUDINARY_API_KEY}:${CLOUDINARY_API_SECRET}`).toString("base64");
    const body = (await read(url, { Authorization: `Basic ${basic}` }, signal, cloudinaryFailure)) as
      | { credits?: { usage?: unknown; limit?: unknown } | null }
      | null
      | undefined;
    try {
      // Usage below zero is a real answer (production, 27 December 2026, #134): nothing of the limit is used.
      const used = amount(notBelowZero(body?.credits?.usage));
      const limit = body?.credits?.limit;
      // A plan without a limit has none in its answer.
      return limit === undefined || limit === null ? { used, unit: "credits" } : { used, limit: amount(limit), unit: "credits" };
    } catch (error) {
      // This shows which field is not as documented.
      console.warn("[quota] cloudinary answer unreadable", JSON.stringify(shapeOf({ credits: body?.credits, answer: body })));
      throw error;
    }
  },
};

async function check(key: QuotaService): Promise<QuotaCheck> {
  const failed = (failureCode: QuotaFailureCode, status?: number): QuotaCheck => ({ key, ok: false, failureCode, failureStatus: status ?? null });
  if (!serviceConfig()[key]) return failed(NOT_CONFIGURED.code);

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), LIMIT_MS);
  try {
    const quota = await READERS[key](stop.signal);
    const at = new Date();
    await recordQuota(key, quota, at);
    return { key, ok: true, quota, quotaCheckedAt: at.toISOString() };
  } catch (error) {
    const { code, status } = error instanceof QuotaError ? error : { ...thrownFailure(error), status: undefined };
    return failed(code, status);
  } finally {
    clearTimeout(timer);
    // LINE's other call may still run when one of the two has failed.
    stop.abort();
  }
}

/**
 * Asks every provider at the same time, each for at most 4 s, and stores each
 * figure that came. A provider that fails keeps its stored figure and time.
 * Never throws.
 */
export function checkQuotas(): Promise<QuotaCheck[]> {
  return Promise.all((["slipok", "line", "cloudinary"] as const).map(check));
}
