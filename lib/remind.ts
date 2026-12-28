// "Remind now" (#147): the Owner asks everyone who still owes on one bill. Each
// person is asked at most once a day per bill and three times in all, and the
// month's LINE messages are shared out in lib/lineBudget.ts.
import mongoose from "mongoose";
import { idOf } from "@/lib/billAccess";
import { isOwnerRow, paidAndDue, type ShareRow } from "@/lib/billStatus";
import { REMINDERS_PER_BILL, type RemindOutcome, type RemindPerson, type RemindResult } from "@/lib/client/remind";
import { bangkokDayKey } from "@/lib/dates";
import { FINDABLE } from "@/lib/findableUser";
import { claimLineReminder, claimUpTo, lineRoom, releaseLineReminder } from "@/lib/lineBudget";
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
  /** What the limits are counted for, when the id can change though the debt is the same. */
  remindKey?: string;
  createdBy?: unknown;
  participants?: Array<ShareRow & { userId?: unknown; name?: string }>;
};

type Owing = RemindPerson & { due: number };

const DAY_MS = 24 * 60 * 60 * 1000;
const keyOf = (billId: unknown, userId: string, now: Date) => `remind:${String(billId)}:${userId}:${bangkokDayKey(now)}`;
const idFor = (bill: RemindBill) => bill.remindKey ?? bill._id;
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
    RateLimit.find({ key: { $in: ids.map((id) => keyOf(idFor(bill), id, now)) } }).select("key").lean(),
    RateLimit.find({ key: { $in: ids.map((id) => totalKeyOf(idFor(bill), id)) }, count: { $gte: REMINDERS_PER_BILL } }).select("key").lean(),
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
      state: off.has(userId) ? "off" : usedUp.has(totalKeyOf(idFor(bill), userId)) ? "limit" : askedToday.has(keyOf(idFor(bill), userId, now)) ? "today" : "ready",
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

/** Takes one of the person's reminders of this bill; false when all are used. */
const claimOfTotal = (key: string, now: Date) => claimUpTo(key, REMINDERS_PER_BILL, new Date(now.getTime() + TOTAL_KEPT_MS));

/** Asks everyone who can be asked now, and says for each person what came of it. */
export async function remindAll(bill: RemindBill, ownerName: string, now: Date = new Date()): Promise<RemindResult[]> {
  const people = await peopleToRemind(bill, now);
  const ready = people.filter((person) => person.state === "ready").map((person) => person.userId);
  // The first of them, as many as the month has room for.
  const mayUseLine = new Set(ready.slice(0, ready.length > 0 ? await lineRoom(now) : 0));
  return Promise.all(
    people.map(async ({ userId, name, due, state }): Promise<RemindResult> => {
      const result = (outcome: RemindOutcome) => ({ userId, name, outcome });
      if (state !== "ready") return result(state);
      const key = keyOf(idFor(bill), userId, now);
      const totalKey = totalKeyOf(idFor(bill), userId);
      let claimed = false;
      let counted = false;
      let line = false;
      const giveBack = async () => {
        if (line) await releaseLineReminder(now);
        line = false;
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
        line = mayUseLine.has(userId) && (await claimLineReminder(now));
        const outcome = await sendPaymentReminder({ billId: bill._id, title: bill.title, payPath: bill.payPath, ownerName, userId, due, line });
        // Not linked, or LINE refused it: that message is still there for somebody else.
        if (line && outcome !== "line") await releaseLineReminder(now);
        line = false;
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
