import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

// Only getServerSession is mocked; the routes, authOptions' callbacks, mongoose
// and the database are real.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { authOptions } from "@/lib/authOptions";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";

const ADMIN_ONLY = "สำหรับผู้ดูแลระบบเท่านั้น";
const SIGN_IN = "กรุณาเข้าสู่ระบบ";
const METHODS = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"] as const;

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/**
 * Every handler of every route under app/api/admin, found on disk, so a route
 * added later is covered without touching this test.
 */
async function adminHandlers(): Promise<Array<{ name: string; handler: Handler }>> {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((f) => path.basename(f) === "route.ts")
    .sort();
  const found: Array<{ name: string; handler: Handler }> = [];
  for (const file of files) {
    const mod = (await import(path.join(root, file))) as Record<string, unknown>;
    for (const method of METHODS) {
      if (typeof mod[method] === "function") {
        found.push({ name: `${method} /api/admin/${file.replace(/\\/g, "/").replace(/\/?route\.ts$/, "")}`, handler: mod[method] as Handler });
      }
    }
  }
  return found;
}

let handlers: Array<{ name: string; handler: Handler }>;
const userId = new mongoose.Types.ObjectId();
const billId = new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db!;

beforeAll(async () => {
  await startTestMongo();
  handlers = await adminHandlers();
}, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  await db().collection("users").insertOne({ _id: userId, name: "u", email: "u@example.com", password: "x", role: "user", disabledAt: null });
  await db().collection("bills").insertOne({ _id: billId, title: "Dinner", createdBy: userId, totalPrice: 100, participants: [], items: [] });
});

/** Every document of every collection, to show that a refused call wrote nothing. */
async function wholeDatabase() {
  const collections = (await db().collections()).sort((a, b) => a.collectionName.localeCompare(b.collectionName));
  return Promise.all(collections.map(async (c) => [c.collectionName, await c.find().toArray()] as const));
}

/**
 * Calls a handler with a body that writes if the call gets through: PATCH on a
 * user ends that user's sessions (an action with no second admin check behind
 * the guard), PUT on a bill renames it, DELETE removes it or the user.
 */
async function callWithWritingBody(handler: Handler) {
  const req = new Request(`http://localhost/api/admin?userId=${userId}`, {
    method: "POST",
    body: JSON.stringify({ action: "revoke-sessions", title: "Changed", confirmEmail: "u@example.com" }),
  });
  const res = await handler(req, { params: Promise.resolve({ userId: String(userId), billId: String(billId) }) });
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } };
}

/** The session the app builds for a token, through authOptions' own callbacks. */
async function sessionFor(token: Record<string, unknown>) {
  const checked = await authOptions.callbacks!.jwt!({ token } as never);
  return authOptions.callbacks!.session!({ session: { user: {}, expires: "" }, token: checked } as never);
}

async function expectEveryHandlerRefuses(session: unknown, status: number, error: string) {
  const before = await wholeDatabase();
  for (const { name, handler } of handlers) {
    getServerSession.mockResolvedValueOnce(session);
    expect({ name, ...(await callWithWritingBody(handler)) }).toEqual({ name, status, body: { ok: false, error } });
  }
  expect(await wholeDatabase()).toEqual(before);
}

describe("every admin route", () => {
  it("finds the admin routes on disk", () => {
    // Thirteen handlers today; fewer means the search above is broken, not that routes went away.
    expect(handlers.length).toBeGreaterThanOrEqual(13);
  });

  it("refuses a signed-in User with 403 and changes nothing", async () => {
    await expectEveryHandlerRefuses({ user: { id: String(userId), email: "u@example.com", role: "user" } }, 403, ADMIN_ONLY);
  });

  it("refuses a caller with no session with 401 and changes nothing", async () => {
    await expectEveryHandlerRefuses(null, 401, SIGN_IN);
  });

  it("refuses an admin demoted while signed in: the session check gives their old token the stored role", async () => {
    // The token still says admin, from before the demotion; the account says user.
    const session = await sessionFor({ id: String(userId), email: "u@example.com", role: "admin", authTime: Date.now() - 60_000 });
    expect(session.user).toMatchObject({ role: "user" });
    await expectEveryHandlerRefuses(session, 403, ADMIN_ONLY);
  });

  it("ends the session of an admin suspended while signed in", async () => {
    await db().collection("users").updateOne({ _id: userId }, { $set: { role: "admin", disabledAt: new Date() } });
    await expect(sessionFor({ id: String(userId), email: "u@example.com", role: "admin", authTime: Date.now() - 60_000 })).rejects.toThrow(
      "Account suspended",
    );
  });
});
