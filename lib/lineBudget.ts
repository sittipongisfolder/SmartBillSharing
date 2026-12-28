// How much of the month's LINE messages may still be used. The plan gives 300 a
// month, and on the free plan a message past that is refused, not charged for:
// every notice of the rest of the month would be lost. Reminders are the one
// kind a person can send as often as they like, so they get a share of their own.
import { bangkokDayKey } from "@/lib/dates";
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

/** Counts a reminder that went by LINE, on top of countLinePush. */
export async function countLineReminder(now: Date = new Date()): Promise<void> {
  await add(reminderKey(now), now).catch((error) => console.error("LINE count failed:", error instanceof Error ? error.name : "unknown"));
}

/** Whether a reminder may still go by LINE this month. A few sent at the same moment can pass together. */
export async function reminderMayUseLine(now: Date = new Date()): Promise<boolean> {
  const [counters, health] = await Promise.all([
    RateLimit.find({ key: { $in: [allKey(now), reminderKey(now)] } }).select("key count").lean(),
    ServiceHealth.findOne({ service: "line" }).select("quota quotaCheckedAt").lean(),
  ]);
  const countOf = (key: string) => counters.find((c) => c.key === key)?.count ?? 0;
  // LINE's figures also know of messages sent before this counter existed.
  const fresh = health?.quotaCheckedAt && monthOf(new Date(health.quotaCheckedAt)) === monthOf(now) ? health.quota : undefined;
  const used = Math.max(countOf(allKey(now)), fresh?.used ?? 0);
  const limit = fresh?.limit ?? PLAN_LIMIT;
  return countOf(reminderKey(now)) < REMINDER_LINE_PER_MONTH && used < limit - KEPT_BACK;
}
