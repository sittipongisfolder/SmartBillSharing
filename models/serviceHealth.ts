import mongoose, { Schema, type Model } from "mongoose";

// What happened last with each outside service and with the daily cron (#35,
// spec #12). One document per service, holding times, closed codes and counts:
// no person, no provider text, no key.

export const SERVICE_KEYS = ["slipok", "typhoon", "line", "cloudinary", "daily-cron"] as const;
export type ServiceKey = (typeof SERVICE_KEYS)[number];

export const FAILURE_CODES = [
  /** 429, or the provider's own "package expired" or "quota used up". */
  "limit_reached",
  /** 401, 403, or the provider does not know our account. */
  "key_rejected",
  "timeout",
  /** No answer at all: the connection failed. */
  "unreachable",
  /** 5xx, or the provider says it is out of order. */
  "provider_error",
  /** Our key is missing. */
  "not_configured",
  /** The daily cron only: the run stopped half way. */
  "crashed",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

/**
 * ok: every summary was made; with_errors: at least one user's summary failed.
 * A message that LINE refused (someone blocked the account, say) is counted in
 * `linePushFailed` and leaves the run ok.
 */
export const CRON_RESULTS = ["ok", "with_errors", "crashed"] as const;
export type CronResult = (typeof CRON_RESULTS)[number];
export type CronCounts = { processed: number; failedUsers: number; linePushFailed: number };

export interface IServiceHealth {
  /** The service itself, so MongoDB's own index keeps it to one document each. */
  _id: ServiceKey;
  /** For the daily cron: the last run that was ok, so not one with_errors. */
  lastSuccessAt?: Date;
  lastFailureAt?: Date;
  lastFailureCode?: FailureCode;
  /** The HTTP status of that failure, when the provider answered with one. */
  lastFailureStatus?: number;
  /** What the numbers count depends on the unit: see Quota in lib/serviceQuota.ts. */
  quota?: { used?: number; limit?: number; remaining?: number; unit?: string };
  /** When that figure was read; a check that fails leaves both as they were. */
  quotaCheckedAt?: Date;
  /** When the last run began. */
  lastRunAt?: Date;
  lastRunResult?: CronResult;
  lastRunCounts?: CronCounts;
}

const serviceHealthSchema = new Schema<IServiceHealth>(
  {
    _id: { type: String, enum: SERVICE_KEYS, required: true },
    lastSuccessAt: Date,
    lastFailureAt: Date,
    lastFailureCode: { type: String, enum: FAILURE_CODES },
    lastFailureStatus: Number,
    quota: { type: new Schema({ used: Number, limit: Number, remaining: Number, unit: String }, { _id: false }) },
    quotaCheckedAt: Date,
    lastRunAt: Date,
    lastRunResult: { type: String, enum: CRON_RESULTS },
    lastRunCounts: { type: new Schema({ processed: Number, failedUsers: Number, linePushFailed: Number }, { _id: false }) },
  },
  // No index of its own, so nothing to create when an instance starts.
  { autoIndex: false, autoCreate: false, versionKey: false },
);

const ServiceHealth: Model<IServiceHealth> =
  mongoose.models.ServiceHealth || mongoose.model<IServiceHealth>("ServiceHealth", serviceHealthSchema);

export default ServiceHealth;
