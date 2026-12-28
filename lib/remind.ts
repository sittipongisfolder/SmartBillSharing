// "Remind now" (#147): the Owner asks everyone who still owes on one bill. Each
// person is asked at most once a day per bill and three times in all, and the
// month's LINE messages are shared out in lib/lineBudget.ts.
import mongoose from "mongoose";
import { idOf } from "@/lib/billAccess";
import { isOwnerRow, paidAndDue, type ShareRow } from "@/lib/billStatus";
import { REMINDERS_PER_BILL, type RemindOutcome, type RemindPerson, type RemindResult } from "@/lib/client/remind";
import { bangkokDayKey } from "@/lib/dates";
import { FINDABLE } from "@/lib/findableUser";
import { countLineReminder, reminderMayUseLine } from "@/lib/lineBudget";
import { sendPaymentReminder } from "@/lib/notify";
import { isDuplicateKeyError } from "@/lib/validation";
import NotificationSettings from "@/models/notificationSettings";
import RateLimit from "@/models/rateLimit";
import User from "@/models/user";

export type RemindBill = {
  _id: mongoose.Types.ObjectId;
  title: string;
  /** A Transfer of a trip asked for as a bill: where it is paid. */
  payPath?: string;
  createdBy?: unknown;
  participants?: Array<ShareRow & { userId?: unknown; name?: string }>;
};

type Owing = RemindPerson & { due: number };

const DAY_MS = 24 * 60 * 60 * 1000;
const keyOf = (billId: unknown, userId: string, now: Date) => `remind:${String(billId)}:${userId}:${bangkokDayKey(now)}`;
/** Counts the reminders of one person on one bill, for as long as a debt plausibly stays open. */
const totalKeyOf = (billId: unknown, userId: string) => `remind-total:${String(billId)}:${userId}`;
const TOTAL_KEPT_MS = 400 * DAY_MS;

/** The Users who owe something on the bill now. Not a Guest, a deleted account or an Admin: they get no notices. */
export async function peopleToRemind(bill: RemindBill, now: Date = new Date()): Promise<Owing[]> {
  const owing = new Map<string, { name: string; due: number }>();
  for (const row of bill.participants ?? []) {
    const userId = idOf(row.userId);
    const { due } = paidAndDue(row, isOwnerRow(row, bill.createdBy));
    if (userId && due > 0 && !owing.has(userId)) owing.set(userId, { name: row.name ?? "", due });
  }
  if (owing.size === 0) return [];

  const ids = [...owing.keys()];
  const [accounts, turnedOff, asked, used] = await Promise.all([
    User.find({ _id: { $in: ids }, ...FINDABLE }).select("_id").lean(),
    NotificationSettings.find({ userId: { $in: ids }, remindersEnabled: false }).select("userId").lean(),
    RateLimit.find({ key: { $in: ids.map((id) => keyOf(bill._id, id, now)) } }).select("key").lean(),
    RateLimit.find({ key: { $in: ids.map((id) => totalKeyOf(bill._id, id)) }, count: { $gte: REMINDERS_PER_BILL } }).select("key").lean(),
  ]);
  const usedUp = new Set(used.map((row) => row.key));
  const reachable = new Set(accounts.map((account) => String(account._id)));
  const off = new Set(turnedOff.map((settings) => String(settings.userId)));
  const askedToday = new Set(asked.map((row) => row.key));
  return [...owing]
    .filter(([userId]) => reachable.has(userId))
    .map(([userId, { name, due }]) => ({
      userId,
      name,
      due,
      state: off.has(userId) ? "off" : usedUp.has(totalKeyOf(bill._id, userId)) ? "limit" : askedToday.has(keyOf(bill._id, userId, now)) ? "today" : "ready",
    }));
}

/**
 * Takes this person's one reminder of the day. The unique key decides, so two
 * presses at once send one. Unlike consumeRateLimit it fails when the database
 * does: a message cannot be taken back.
 */
async function claim(key: string, now: Date): Promise<boolean> {
  try {
    await RateLimit.create({ key, count: 1, expiresAt: new Date(now.getTime() + DAY_MS) });
    return true;
  } catch (error) {
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
}

/** Takes one of the person's reminders of this bill. The filter and the unique key decide together, so presses at once cannot pass the limit. */
async function claimOfTotal(key: string, now: Date): Promise<boolean> {
  try {
    await RateLimit.updateOne(
      { key, count: { $lt: REMINDERS_PER_BILL } },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + TOTAL_KEPT_MS) } },
      { upsert: true },
    );
    return true;
  } catch (error) {
    // The counter exists and is full: the upsert tried to insert a second one.
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
}

/** Asks everyone who can be asked now, and says for each person what came of it. */
export async function remindAll(bill: RemindBill, ownerName: string, now: Date = new Date()): Promise<RemindResult[]> {
  const people = await peopleToRemind(bill, now);
  const line = people.some((person) => person.state === "ready") && (await reminderMayUseLine(now));
  return Promise.all(
    people.map(async ({ userId, name, due, state }): Promise<RemindResult> => {
      const result = (outcome: RemindOutcome) => ({ userId, name, outcome });
      if (state !== "ready") return result(state);
      const key = keyOf(bill._id, userId, now);
      const totalKey = totalKeyOf(bill._id, userId);
      let claimed = false;
      let counted = false;
      const giveBack = async () => {
        if (counted) await RateLimit.updateOne({ key: totalKey }, { $inc: { count: -1 } }).catch(() => undefined);
        if (claimed) await RateLimit.deleteOne({ key }).catch(() => undefined);
      };
      try {
        claimed = await claim(key, now);
        if (!claimed) return result("today");
        counted = await claimOfTotal(totalKey, now);
        if (!counted) {
          await giveBack();
          return result("limit");
        }
        const outcome = await sendPaymentReminder({ billId: bill._id, title: bill.title, payPath: bill.payPath, ownerName, userId, due, line });
        if (outcome === "line") await countLineReminder(now);
        return result(outcome);
      } catch (error) {
        console.error("Reminder failed:", error instanceof Error ? error.name : "unknown");
        // Nothing reached the person, so they can be asked again today, and it was not one of their three.
        await giveBack();
        return result("failed");
      }
    }),
  );
}
