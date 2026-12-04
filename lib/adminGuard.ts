// A lease lock for "at least one active admin". Counting the other admins and
// then writing are two steps; without this, two admins demoting or suspending
// each other at once both pass the count. Why a lock and not a counter: the
// users collection stays the only truth (admins made by a script or a seed are
// counted too). Why not a transaction: it needs a replica set, and two writes
// to different users would still both pass (write skew).

import { randomUUID } from "node:crypto";
import { connectMongoDB } from "@/lib/mongodb";
import AdminGuard from "@/models/adminGuard";
import { isDuplicateKeyError } from "@/lib/validation";

const KEY = "last-admin";
/** Longer than any write under the lock; a crashed holder frees it after this. */
const LEASE_MS = 10_000;
const WAIT_MS = 5_000;
const POLL_MS = 25;

export class AdminGuardBusyError extends Error {
  constructor() {
    super("admin guard is busy");
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function tryAcquire(owner: string): Promise<boolean> {
  const now = new Date();
  try {
    // Matches only when the lease has ended. When the lock is held the filter
    // misses, the upsert tries to insert the same key and fails with a
    // duplicate key error: that is "busy".
    await AdminGuard.findOneAndUpdate(
      { key: KEY, expiresAt: { $lte: now } },
      { $set: { owner, expiresAt: new Date(now.getTime() + LEASE_MS) } },
      { upsert: true },
    );
    return true;
  } catch (error) {
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
}

/**
 * Runs `fn` while holding the lock. A request that finds it taken retries for
 * a few seconds, so by the time it counts, the first request has finished.
 * Throws AdminGuardBusyError when the lock stays taken.
 */
export async function withAdminGuard<T>(fn: () => Promise<T>): Promise<T> {
  await connectMongoDB();
  // The lock relies on the unique index on key; wait until it exists, or two first requests could both insert.
  await AdminGuard.init();
  const owner = randomUUID();
  const giveUpAt = Date.now() + WAIT_MS;
  while (!(await tryAcquire(owner))) {
    if (Date.now() >= giveUpAt) throw new AdminGuardBusyError();
    await sleep(POLL_MS);
  }
  try {
    return await fn();
  } finally {
    // Only our own lease: if it expired and another request took the lock, leave it.
    await AdminGuard.deleteOne({ key: KEY, owner }).catch((error) => console.error("Admin guard release failed:", error));
  }
}
