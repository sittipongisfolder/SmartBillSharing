import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";

// Only who is signed in is mocked. authOptions is real, so its session check
// (the jwt callback) decides which sessions survive, as it does in the app.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));

import User from "@/models/user";
import { authOptions } from "@/lib/authOptions";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST } from "@/app/api/account/sessions/route";

const PASSWORD = "correct horse 1";
const HOUR = 60 * 60 * 1000;
const SESSION_ENDED = "Password changed since this session started";

let userId: string;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  const _id = new mongoose.Types.ObjectId();
  // An account in its oldest shape: made before suspension and "sign out other
  // devices" existed, so it has no disabledAt and no sessionsRevokedAt at all.
  await User.collection.insertOne({
    _id,
    name: "Somchai",
    email: "somchai@example.com",
    password: await bcrypt.hash(PASSWORD, 4),
    role: "user",
  });
  userId = String(_id);
});

async function signOutOthers(currentPassword: unknown) {
  getServerSession.mockResolvedValueOnce({ user: { id: userId, email: "somchai@example.com" } });
  const res = await POST(new Request("http://localhost/api/account/sessions", { method: "POST", body: JSON.stringify({ currentPassword }) }));
  return { status: res.status, body: (await res.json()) as { ok: boolean; message?: string; keepSessionKey?: string } };
}

/** The app's own session check, run on a session that signed in an hour ago. */
function checkSession(extra: { trigger?: "update"; session?: unknown } = {}) {
  const token = { id: userId, email: "somchai@example.com", authTime: Date.now() - HOUR };
  return authOptions.callbacks!.jwt!({ token, ...extra } as never);
}

const sendKey = (key: unknown) => checkSession({ trigger: "update", session: { passwordChangeKey: key } });

const revokedAt = async () => (await User.findById(userId).lean())?.sessionsRevokedAt ?? null;

describe("POST /api/account/sessions: sign out other devices", () => {
  it.each([
    ["a wrong password", "wrong password", "รหัสผ่านปัจจุบันไม่ถูกต้อง"],
    ["an empty password", "", "กรุณากรอกรหัสผ่านปัจจุบัน"],
  ])("refuses %s and leaves the other sessions signed in", async (_name, typed, message) => {
    expect(await signOutOthers(typed)).toEqual({ status: 400, body: { ok: false, message } });
    expect(await revokedAt()).toBeNull();
    await expect(checkSession()).resolves.toMatchObject({ id: userId });
  });

  it("with the right password ends every older session, and the tab holding the key stays", async () => {
    const res = await signOutOthers(PASSWORD);
    expect(res.status).toBe(200);
    const key = res.body.keepSessionKey;
    expect(typeof key).toBe("string");

    // Another device: only its cookie, no key, or a key it made up.
    await expect(checkSession()).rejects.toThrow(SESSION_ENDED);
    await expect(sendKey("made-up-key")).rejects.toThrow(SESSION_ENDED);
    // This tab sends the key back and keeps its session.
    await expect(sendKey(key)).resolves.toMatchObject({ id: userId });
    // The key works once: a copy of it sent again is refused.
    await expect(sendKey(key)).rejects.toThrow(SESSION_ENDED);
  });
});
