// "Remind now" (#147): the Owner asks everyone who still owes on one bill. Each
// person is asked at most once a day per bill; the LINE plan is 300 messages a month.
import mongoose from "mongoose";
import { idOf } from "@/lib/billAccess";
import { isOwnerRow, paidAndDue, type ShareRow } from "@/lib/billStatus";
import type { RemindOutcome, RemindPerson, RemindResult } from "@/lib/client/remind";
import { bangkokDayKey } from "@/lib/dates";
import { FINDABLE } from "@/lib/findableUser";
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
  const [accounts, turnedOff, asked] = await Promise.all([
    User.find({ _id: { $in: ids }, ...FINDABLE }).select("_id").lean(),
    NotificationSettings.find({ userId: { $in: ids }, remindersEnabled: false }).select("userId").lean(),
    RateLimit.find({ key: { $in: ids.map((id) => keyOf(bill._id, id, now)) } }).select("key").lean(),
  ]);
  const reachable = new Set(accounts.map((account) => String(account._id)));
  const off = new Set(turnedOff.map((settings) => String(settings.userId)));
  const askedToday = new Set(asked.map((row) => row.key));
  return [...owing]
    .filter(([userId]) => reachable.has(userId))
    .map(([userId, { name, due }]) => ({
      userId,
      name,
      due,
      state: off.has(userId) ? "off" : askedToday.has(keyOf(bill._id, userId, now)) ? "today" : "ready",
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

/** Asks everyone who can be asked now, and says for each person what came of it. */
export async function remindAll(bill: RemindBill, ownerName: string, now: Date = new Date()): Promise<RemindResult[]> {
  const people = await peopleToRemind(bill, now);
  return Promise.all(
    people.map(async ({ userId, name, due, state }): Promise<RemindResult> => {
      const result = (outcome: RemindOutcome) => ({ userId, name, outcome });
      if (state !== "ready") return result(state);
      const key = keyOf(bill._id, userId, now);
      let claimed = false;
      try {
        claimed = await claim(key, now);
        if (!claimed) return result("today");
        return result(await sendPaymentReminder({ billId: bill._id, title: bill.title, payPath: bill.payPath, ownerName, userId, due }));
      } catch (error) {
        console.error("Reminder failed:", error instanceof Error ? error.name : "unknown");
        // Nothing reached the person, so they can be asked again today.
        if (claimed) await RateLimit.deleteOne({ key }).catch(() => undefined);
        return result("failed");
      }
    }),
  );
}
