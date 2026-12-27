import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";

// Only who is signed in is mocked. authOptions is real: its sign-in
// (authorize) and its session check (the jwt callback) run as in the app.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import User from "@/models/user";
import { ACCOUNT_SUSPENDED, authOptions } from "@/lib/authOptions";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { PATCH } from "@/app/api/admin/users/[userId]/route";
import { POST as signOutOtherDevices } from "@/app/api/account/sessions/route";

const PASSWORD = "correct horse 1";
const EMAIL = "somchai@example.com";
const HOUR = 60 * 60 * 1000;
const SUSPENDED = "Account suspended";
const SESSION_ENDED = "Password changed since this session started";

let adminId: string;
let userId: string;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  const admin = new mongoose.Types.ObjectId();
  const user = new mongoose.Types.ObjectId();
  await User.collection.insertMany([
    { _id: admin, name: "Admin", email: "admin@example.com", password: "x", role: "admin", disabledAt: null },
    { _id: user, name: "Somchai", email: EMAIL, password: await bcrypt.hash(PASSWORD, 4), role: "user", disabledAt: null, sessionsRevokedAt: null },
  ]);
  adminId = String(admin);
  userId = String(user);
});

/** The credentials sign-in the login page uses (CredentialsProvider keeps it under options). */
function signIn() {
  const provider = authOptions.providers[0] as unknown as {
    options: { authorize: (credentials: Record<string, string>, req: { headers: Record<string, string> }) => Promise<{ id: string } | null> };
  };
  return provider.options.authorize({ username: EMAIL, password: PASSWORD }, { headers: {} });
}

/** The app's session check, on a session that signed in at `authTime`. */
function checkSession(authTime: number, extra: { trigger?: "update"; session?: unknown } = {}) {
  return authOptions.callbacks!.jwt!({ token: { id: userId, email: EMAIL, authTime }, ...extra } as never);
}

async function adminAction(action: "suspend" | "restore") {
  getServerSession.mockResolvedValueOnce({ user: { id: adminId, email: "admin@example.com", role: "admin" } });
  const req = new Request(`http://localhost/api/admin/users/${userId}`, { method: "PATCH", body: JSON.stringify({ action }) });
  return (await PATCH(req, { params: Promise.resolve({ userId }) })).status;
}

describe("a suspended account", () => {
  it("signs in while active (the control for the refusals below)", async () => {
    await expect(signIn()).resolves.toMatchObject({ id: userId });
  });

  it("cannot sign in with the right password, and its open session ends", async () => {
    const oldSession = Date.now() - HOUR;
    await expect(checkSession(oldSession)).resolves.toMatchObject({ id: userId });

    expect(await adminAction("suspend")).toBe(200);

    await expect(signIn()).rejects.toThrow(ACCOUNT_SUSPENDED);
    await expect(checkSession(oldSession)).rejects.toThrow(SUSPENDED);
  });

  it("stored in the old shape (disabledAt only, no sessionsRevokedAt) still has its open session ended", async () => {
    // The shape the first suspend wrote (fb0bb70): disabledAt only.
    await User.collection.replaceOne(
      { _id: new mongoose.Types.ObjectId(userId) },
      { name: "Somchai", email: EMAIL, password: "x", role: "user", disabledAt: new Date(), passwordChangeKeyHash: null },
    );
    await expect(checkSession(Date.now() - HOUR)).rejects.toThrow(SUSPENDED);
  });

  it("after a restore, its session from before the suspension stays ended and a new sign-in works", async () => {
    const oldSession = Date.now() - HOUR;
    expect(await adminAction("suspend")).toBe(200);
    expect(await adminAction("restore")).toBe(200);

    await expect(checkSession(oldSession)).rejects.toThrow(SESSION_ENDED);

    await expect(signIn()).resolves.toMatchObject({ id: userId });
    await expect(checkSession(Date.now())).resolves.toMatchObject({ id: userId });
  });

  it("after a quick restore, a keep-session key from before the suspension no longer keeps a session", async () => {
    // The owner signs out other devices; their tab holds the one-time key.
    getServerSession.mockResolvedValueOnce({ user: { id: userId, email: EMAIL } });
    const res = await signOutOtherDevices(
      new Request("http://localhost/api/account/sessions", { method: "POST", body: JSON.stringify({ currentPassword: PASSWORD }) }),
    );
    const { keepSessionKey } = (await res.json()) as { keepSessionKey: string };

    expect(await adminAction("suspend")).toBe(200);
    expect(await adminAction("restore")).toBe(200);

    await expect(checkSession(Date.now() - HOUR, { trigger: "update", session: { passwordChangeKey: keepSessionKey } })).rejects.toThrow(
      SESSION_ENDED,
    );
  });
});
