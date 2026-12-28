// How much of the month's LINE messages may still be used. The plan gives 300 a
// month, and on the free plan a message past that is refused, not charged for:
// every notice of the rest of the month would be lost. Reminders are the one
// kind a person can send as often as they like, so they get a share of their own.
import { bangkokDayKey } from "@/lib/dates";
import { isDuplicateKeyError } from "@/lib/validation";
import RateLimit from "@/models/rateLimit";
import ServiceHealth from "@/models/serviceHealth";

/** LINE messages that reminders may use in a month. */
export const REMINDER_LINE_PER_MONTH = 100;
/** Left for the notices nobody presses a button for. */
const KEPT_BACK = 30;
/** The free plan in Thailand; LINE's own figure is used when it was read. */
const PLAN_LIMIT = 300;
const KEEP_MS = 45 * 24 * 60 * 60 * 1000;

// LINE's month turns at midnight in Japan, two hours before ours: close enough for a budget.
const monthOf = (now: Date) => bangkokDayKey(now).slice(0, 7);
const allKey = (now: Date) => `line-month:${monthOf(now)}`;
const reminderKey = (now: Date) => `line-reminders:${monthOf(now)}`;

const add = (key: string, now: Date) =>
  RateLimit.updateOne({ key }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + KEEP_MS) } }, { upsert: true });

/** Counts one push message. A count that fails never fails the message. */
export async function countLinePush(now: Date = new Date()): Promise<void> {
  await add(allKey(now), now).catch((error) => console.error("LINE count failed:", error instanceof Error ? error.name : "unknown"));
}

/**
 * How many messages are left this month before the ones kept back. One press
 * reminds up to 50 people, so it is told how many of them may use LINE.
 */
export async function lineRoom(now: Date = new Date()): Promise<number> {
  const [counter, health] = await Promise.all([
    RateLimit.findOne({ key: allKey(now) }).select("count").lean(),
    ServiceHealth.findOne({ service: "line" }).select("quota quotaCheckedAt").lean(),
  ]);
  // LINE's figures also know of messages sent before this counter existed.
  const fresh = health?.quotaCheckedAt && monthOf(new Date(health.quotaCheckedAt)) === monthOf(now) ? health.quota : undefined;
  const used = Math.max(counter?.count ?? 0, fresh?.used ?? 0);
  return Math.max(0, (fresh?.limit ?? PLAN_LIMIT) - KEPT_BACK - used);
}

/**
 * Adds one to a counter unless it has reached `max`. The filter and the unique
 * key decide together, so calls at once cannot pass the limit: on a full
 * counter the upsert tries to insert a second one and fails. The same failure
 * comes when two calls make the counter at once, so that is tried again.
 */
export async function claimUpTo(key: string, max: number, expiresAt: Date): Promise<boolean> {
  for (const lastTry of [false, true]) {
    try {
      await RateLimit.updateOne({ key, count: { $lt: max } }, { $inc: { count: 1 }, $setOnInsert: { expiresAt } }, { upsert: true });
      return true;
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      if (lastTry) return false;
    }
  }
  return false;
}

/** Takes one of the month's reminders by LINE; false when they are used up. */
export const claimLineReminder = (now: Date = new Date()): Promise<boolean> =>
  claimUpTo(reminderKey(now), REMINDER_LINE_PER_MONTH, new Date(now.getTime() + KEEP_MS));

/** Gives one back: the reminder did not go by LINE after all. */
export async function releaseLineReminder(now: Date = new Date()): Promise<void> {
  await RateLimit.updateOne({ key: reminderKey(now), count: { $gt: 0 } }, { $inc: { count: -1 } }).catch(() => undefined);
}
