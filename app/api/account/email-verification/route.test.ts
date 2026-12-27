import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Ticket #45: the owner of an account from before proves its address, by a link
// asked for in settings or by a password reset. Mocks: who is signed in,
// nodemailer, and lib/afterResponse.ts. The routes, mongoose and the database are real.
const { getServerSession, sendMail, afterTasks } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  sendMail: vi.fn(),
  afterTasks: [] as Array<() => Promise<void>>,
}));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/afterResponse", async (original) => {
  const { runLogged } = await original<typeof import("@/lib/afterResponse")>();
  return { afterResponse: (what: string, work: () => Promise<unknown>) => void afterTasks.push(() => runLogged(what, work)) };
});

import { ADMIN_NOT_A_USER } from "@/lib/adminAuth";
import { messageFrom } from "@/lib/client/api";
import { eraseAccount } from "@/lib/eraseAccount";
import { hashToken } from "@/lib/tokens";
import AuditLog from "@/models/auditLog";
import EmailVerification from "@/models/emailVerification";
import RateLimit from "@/models/rateLimit";
import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST as ask } from "@/app/api/account/email-verification/route";
import { GET as profile } from "@/app/api/account/profile/route";
import { POST as resetPassword } from "@/app/api/auth/reset-password/route";
import { POST as verify } from "@/app/api/auth/verify-email/route";
import { POST as register } from "@/app/api/register/route";

const INVALID = "ลิงก์ไม่ถูกต้องหรือหมดอายุแล้ว";
const HOUR = 60 * 60 * 1000;
const me = new mongoose.Types.ObjectId();
const other = new mongoose.Types.ObjectId();
/**
 * A row as the register route stored it before #6 (User.create in
 * app/api/register/route.ts at 8dc1720, the form's fields and the schema's
 * defaults), for a form without PromptPay. It never knew emailVerifiedAt.
 */
const account = {
  password: "x", bank: "กรุงไทย", role: "user", lineNotifyEnabled: false,
  resetPasswordToken: null, resetPasswordExpiresAt: null, passwordChangedAt: null, passwordChangeKeyHash: null,
  disabledAt: null, sessionsRevokedAt: null, deletedAt: null, createdAt: new Date("2025-01-01"), updatedAt: new Date("2025-01-01"), __v: 0,
};

const signedInAs = (session: object | null) => getServerSession.mockResolvedValue(session);
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });
/** With a body that names somebody else, which must count for nothing. */
const send = async () => answer(await (ask as (req: Request) => Promise<Response>)(new Request("http://localhost/api/account/email-verification", { method: "POST", body: JSON.stringify({ email: "victim@example.com", userId: String(other) }) })));
const press = async (token: string) =>
  answer(await verify(new Request("http://localhost/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) })));
const lastLink = () => /\/verify-email\?token=([\w-]+)(\S*)/.exec(sendMail.mock.lastCall![0].text)!;
/** Presses the settings button and gives the token of the mailed link. */
const link = async () => {
  expect((await send()).status).toBe(200);
  return lastLink()[1];
};
const users = () => User.collection.find().sort({ _id: 1 }).toArray();
const mine = async () => (await User.collection.findOne({ _id: me }))!;
const records = () => EmailVerification.collection.find().toArray();
const actions = async () => (await AuditLog.find().sort({ _id: 1 }).lean()).map((r) => r.action);
const everything = async () => [await users(), await records(), await actions(), await RateLimit.find().lean()];
const change = (set: object, unset?: object) => User.collection.updateOne({ _id: me }, { $set: set, ...(unset ? { $unset: unset } : {}) } as never);

beforeAll(async () => {
  await startTestMongo();
  await Promise.all([User.init(), EmailVerification.init(), RateLimit.init()]);
}, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  afterTasks.length = 0;
  sendMail.mockReset().mockResolvedValue({});
  getServerSession.mockReset();
  for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) vi.stubEnv(key, "test");
  vi.stubEnv("NEXTAUTH_URL", "https://smartbill.example");
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  await User.collection.insertMany([
    { _id: me, name: "Ann", email: "ann@example.com", bankAccountNumber: "1111111111", ...account },
    { _id: other, name: "Bob", email: "bob@example.com", bankAccountNumber: "2222222222", ...account },
  ] as never);
  signedInAs({ user: { id: String(me), email: "ann@example.com", name: "Ann", role: "user" } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("asking for the link in settings", () => {
  it.each([
    ["field missing", {}, undefined],
    ["field null", { emailVerifiedAt: null }, undefined],
    ["role missing", {}, { role: "" }],
  ])("%s: mails the account's own address and stores one record without the token", async (_name, set, unset) => {
    await change({ name: "Ann", ...set }, unset);
    const before = await users();
    const start = Date.now();
    expect(await send()).toMatchObject({ status: 200, body: { ok: true, emailVerified: false } });

    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.to).toEqual({ name: "", address: "ann@example.com" });
    const [, token, rest] = lastLink();
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain(`https://smartbill.example/verify-email?token=${token}`);
      expect(part).toContain("24 hours");
      expect(part).not.toContain("create");
    }
    expect(rest).toBe("&kind=confirm");
    const [record, ...more] = await records();
    expect(more).toEqual([]);
    expect(record).toEqual({
      _id: expect.any(mongoose.Types.ObjectId), kind: "confirm", email: "ann@example.com", userId: me, tokenHash: hashToken(token), expiresAt: expect.any(Date),
    });
    expect(record.expiresAt.getTime()).toBeGreaterThanOrEqual(start + 24 * HOUR);
    // Asking proves nothing yet.
    expect(await users()).toEqual(before);
  });

  it("an account already verified: nothing mailed and nothing written, not even a counter", async () => {
    await change({ emailVerifiedAt: new Date() });
    const before = await everything();
    expect(await send()).toMatchObject({ status: 200, body: { ok: true, emailVerified: true } });
    expect(sendMail).not.toHaveBeenCalled();
    expect(await everything()).toEqual(before);
  });

  it("an Admin: 403 with the guard's message, nothing written or mailed", async () => {
    signedInAs({ user: { id: String(me), email: "ann@example.com", role: "admin" } });
    const before = await everything();
    const { status, body } = await send();
    expect({ status, error: body.error }).toEqual({ status: 403, error: ADMIN_NOT_A_USER });
    // What the settings page would show.
    expect(messageFrom(body, status)).toBe(ADMIN_NOT_A_USER);
    expect(await everything()).toEqual(before);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("no session: 401, nothing written or mailed", async () => {
    signedInAs(null);
    const before = await everything();
    expect((await send()).status).toBe(401);
    expect(await everything()).toEqual(before);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("an account deleted while its session was still read: 404, nothing written or mailed", async () => {
    await change({ deletedAt: new Date() });
    const before = await everything();
    expect((await send()).status).toBe(404);
    expect(await everything()).toEqual(before);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("the fourth in an hour: told how long to wait, and the last mailed link still works", async () => {
    await link();
    await link();
    const token = await link();
    const { status, body } = await send();
    expect(status).toBe(429);
    expect(messageFrom(body, status)).toMatch(/นาที/);
    expect(sendMail).toHaveBeenCalledTimes(3);
    expect(await press(token)).toMatchObject({ status: 200 });
  });

  it("counts per user, not together with register: a stranger typing the address there cannot use it up", async () => {
    await RateLimit.collection.insertOne({ key: "verification-mail:email:ann@example.com", count: 3, expiresAt: new Date(Date.now() + HOUR) } as never);
    await link();
  });

  it("the daily budget used up: says so, keeps the earlier link, and does not count against the user", async () => {
    const token = await link();
    await RateLimit.collection.updateOne({ key: "verification-mail:day" }, { $set: { count: 300 } });
    for (let i = 0; i < 4; i += 1) {
      const { status, body } = await send();
      expect(status).toBe(503);
      expect(messageFrom(body, status)).toContain("พรุ่งนี้");
    }
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(await press(token)).toMatchObject({ status: 200 });
  });

  it("a mail that fails is told to the owner, and logged without the link", async () => {
    sendMail.mockImplementation(async ({ text }) => {
      throw Object.assign(new Error(text), { code: "ESOCKET" });
    });
    const { status, body } = await send();
    expect(status).toBe(502);
    expect(messageFrom(body, status)).toContain("ส่งอีเมลไม่สำเร็จ");
    const log = vi.mocked(console.error).mock.calls.flat().map((x) => (x instanceof Error ? x.stack : JSON.stringify(x))).join();
    expect(log).toContain("ESOCKET");
    expect(log).not.toContain(lastLink()[1]);
  });

  it("a mail that fails puts the earlier link back, and says that it still works", async () => {
    const token = await link();
    const before = await records();
    sendMail.mockRejectedValueOnce(new Error("down"));
    const { status, body } = await send();
    expect(status).toBe(502);
    expect(messageFrom(body, status)).toContain("ลิงก์นั้นยังใช้ได้");
    expect(await records()).toEqual(before);
    expect(await press(token)).toMatchObject({ status: 200 });
  });

  it("the first mail fails, or the earlier link is too old: no word of an earlier link", async () => {
    sendMail.mockRejectedValue(new Error("down"));
    expect((await send()).body.error).not.toContain("ลิงก์นั้น");
    await EmailVerification.collection.updateOne({}, { $set: { expiresAt: new Date(Date.now() - 1) } });
    expect((await send()).body.error).not.toContain("ลิงก์นั้น");
  });

  it("a mail that fails after another request stored a newer link leaves that one", async () => {
    await link();
    let newer = "";
    sendMail.mockImplementationOnce(async () => {
      newer = await link();
      throw new Error("down");
    });
    const { body } = await send();
    expect(body.error).not.toContain("ลิงก์นั้น");
    expect(await press(newer)).toMatchObject({ status: 200 });
  });

  it("a database failure is logged by its codes only", async () => {
    vi.spyOn(User, "findOne").mockImplementationOnce((() => {
      throw Object.assign(new Error("dup key: ann@example.com"), { code: 11000 });
    }) as never);
    expect((await send()).status).toBe(500);
    const log = vi.mocked(console.error).mock.calls.flat().map((x) => (x instanceof Error ? x.stack : JSON.stringify(x))).join();
    expect(log).toContain("11000");
    expect(log).not.toContain("ann@example.com");
  });

  it("production with no SMTP: 503, nothing written", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SMTP_HOST", "");
    const before = await everything();
    expect((await send()).status).toBe(503);
    expect(await everything()).toEqual(before);
  });

  it("asked several times at once: one record, whose link works", async () => {
    await Promise.all([send(), send(), send()]);
    expect(await records()).toHaveLength(1);
    const texts = sendMail.mock.calls.map(([mail]) => /token=([\w-]+)/.exec(mail.text)![1]);
    const statuses = [];
    for (const token of texts) statuses.push((await press(token)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
  });
});

describe("the link of an account from before", () => {
  it("sets the field of that account only, once, with one audit row, and creates nobody", async () => {
    const [before, bob] = [await mine(), await User.collection.findOne({ _id: other })];
    const token = await link();
    const start = Date.now();
    expect(await press(token)).toMatchObject({ status: 200, body: { ok: true, kind: "confirm" } });

    const after = await mine();
    expect(after).toEqual({ ...before, emailVerifiedAt: expect.any(Date), updatedAt: expect.any(Date) });
    expect(after.emailVerifiedAt.getTime()).toBeGreaterThanOrEqual(start);
    expect(await User.collection.findOne({ _id: other })).toEqual(bob);
    expect(await users()).toHaveLength(2);
    expect(await records()).toEqual([]);
    expect(await AuditLog.find().lean()).toMatchObject([{ action: "EMAIL_VERIFIED", actorId: String(me), actorEmail: "ann@example.com", targetId: String(me) }]);

    expect(await press(token)).toEqual({ status: 400, body: { ok: false, reason: "invalid", message: INVALID } });
    expect(await mine()).toEqual(after);
  });

  it("pressed several times at once: one audit row", async () => {
    const token = await link();
    const statuses = (await Promise.all([press(token), press(token), press(token)])).map((a) => a.status);
    expect(statuses).toContain(200);
    expect(statuses).not.toContain(500);
    expect(await actions()).toEqual(["EMAIL_VERIFIED"]);
  });

  it("replaced by a newer one: refused, and the newer works", async () => {
    const old = await link();
    const newer = await link();
    expect(await press(old)).toMatchObject({ status: 400, body: { reason: "invalid" } });
    expect((await mine()).emailVerifiedAt).toBeUndefined();
    expect(await press(newer)).toMatchObject({ status: 200 });
  });

  it("expired: refused at the very millisecond, though its record is still there; just before it works", async () => {
    const token = await link();
    const [{ expiresAt }] = await records();
    vi.useFakeTimers({ toFake: ["Date"], now: expiresAt });
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "invalid" } });
    expect((await mine()).emailVerifiedAt).toBeUndefined();
    vi.setSystemTime(expiresAt.getTime() - 1);
    expect(await press(token)).toMatchObject({ status: 200 });
  });

  it.each([
    ["the address is another one by now", { email: "new@example.com" }],
    ["the account was deleted, though the address were the same", { deletedAt: new Date() }],
  ])("%s: refused, nothing set, and the record goes", async (_name, set) => {
    const token = await link();
    await change(set);
    const before = await users();
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "invalid" } });
    expect(await users()).toEqual(before);
    expect(await records()).toEqual([]);
    expect(await actions()).toEqual([]);
  });

  it("an erased account: its record goes with it, and a record written during the erasure cannot change the tombstone", async () => {
    const token = await link();
    const [record] = await records();
    expect(await eraseAccount(String(me))).toMatchObject({ ok: true });
    expect(await records()).toEqual([]);
    await EmailVerification.collection.insertOne(record);
    const before = await users();
    expect(await press(token)).toMatchObject({ status: 400 });
    expect(await users()).toEqual(before);
    // Running the deletion again clears such a record too, by the account's id.
    await EmailVerification.collection.insertOne(record);
    await eraseAccount(String(me));
    expect(await records()).toEqual([]);
  });

  it("a suspended account: the address is proved all the same, and the account stays suspended", async () => {
    const token = await link();
    const disabledAt = new Date();
    await change({ disabledAt });
    expect(await press(token)).toMatchObject({ status: 200 });
    expect(await mine()).toMatchObject({ disabledAt, emailVerifiedAt: expect.any(Date) });
  });

  it("verified meanwhile by a password reset: says it is done, keeps the first date, writes no second row", async () => {
    const token = await link();
    const emailVerifiedAt = new Date(Date.now() - HOUR);
    await change({ emailVerifiedAt });
    expect(await press(token)).toMatchObject({ status: 200, body: { kind: "confirm" } });
    expect((await mine()).emailVerifiedAt).toEqual(emailVerifiedAt);
    expect(await actions()).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it.each(["updateOne", "deleteOne"] as const)("the database fails (%s): the next press finishes, one audit row", async (method) => {
    const token = await link();
    const down = (() => {
      throw new Error("down");
    }) as never;
    if (method === "updateOne") vi.spyOn(User, "updateOne").mockImplementationOnce(down);
    else vi.spyOn(EmailVerification, "deleteOne").mockImplementationOnce(down);
    expect(await press(token)).toMatchObject({ status: 500, body: { reason: "retry" } });
    expect(await press(token)).toMatchObject({ status: 200 });
    expect((await mine()).emailVerifiedAt).toBeInstanceOf(Date);
    expect(await actions()).toEqual(["EMAIL_VERIFIED"]);
  });
});

describe("a link of one kind never does the other's job", () => {
  it("a confirm record creates no account, even with a whole form in it", async () => {
    const token = await link();
    await EmailVerification.collection.updateOne({}, {
      $set: { accountId: new mongoose.Types.ObjectId(), name: "Eve", passwordHash: "x", bank: "กรุงไทย", bankAccountNumber: "3333333333" },
    });
    await User.collection.deleteOne({ _id: me });
    expect(await press(token)).toMatchObject({ status: 400 });
    expect((await users()).map((u) => u.name)).toEqual(["Bob"]);
  });

  it("a register link does not verify the account that has the address by now, even with its id in it", async () => {
    const form = { username: "Cat", email: "cat@example.com", password: "correct horse 1", bank: "กสิกรไทย", bankAccountNumber: "3333333333" };
    await register(new NextRequest("http://localhost/api/register", { method: "POST", body: JSON.stringify(form) }));
    for (const task of afterTasks.splice(0)) await task();
    const token = lastLink()[1];
    expect(lastLink()[2]).toBe("");
    await change({ email: "cat@example.com" });
    await EmailVerification.collection.updateOne({}, { $set: { userId: me } });
    const before = await users();
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "taken", field: "email" } });
    expect(await users()).toEqual(before);
  });

  it("the address's pending registration and the account's record do not replace each other", async () => {
    await EmailVerification.collection.insertOne({ kind: "register", email: "ann@example.com", tokenHash: "theirs", expiresAt: new Date(Date.now() + HOUR) } as never);
    await link();
    expect((await records()).map((r) => r.kind).sort()).toEqual(["confirm", "register"]);
  });
});

describe("the profile says whether the address is verified", () => {
  it.each([
    ["missing", {}, false],
    ["null", { emailVerifiedAt: null }, false],
    ["set", { emailVerifiedAt: new Date() }, true],
  ])("%s", async (_name, set, expected) => {
    await change({ name: "Ann", ...set });
    const { status, body } = await answer(await profile());
    expect(status).toBe(200);
    expect((body.profile as { emailVerified: boolean }).emailVerified).toBe(expected);
    expect(body.profile).not.toHaveProperty("emailVerifiedAt");
  });
});

describe("a completed password reset proves the mailbox", () => {
  const reset = async (token: string, password = "another horse 2") =>
    answer(await resetPassword(new Request("http://localhost/api/auth/reset-password", { method: "POST", body: JSON.stringify({ token, password }) })));
  const asked = (more: object = {}) => change({ resetPasswordToken: hashToken("reset-token"), resetPasswordExpiresAt: new Date(Date.now() + HOUR), ...more });

  it.each([["missing", {}], ["null", { emailVerifiedAt: null }]])("sets the field when it is %s, and the audit trail shows it", async (_name, more) => {
    await asked(more);
    expect(await reset("reset-token")).toMatchObject({ status: 200 });
    const row = await mine();
    expect(row.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await bcrypt.compare("another horse 2", row.password)).toBe(true);
    expect(await actions()).toEqual(["PASSWORD_RESET", "EMAIL_VERIFIED"]);
    expect((await User.collection.findOne({ _id: other }))!.emailVerifiedAt).toBeUndefined();
  });

  it("keeps the first date of a verified account", async () => {
    const emailVerifiedAt = new Date(Date.now() - HOUR);
    await asked({ emailVerifiedAt });
    expect(await reset("reset-token")).toMatchObject({ status: 200 });
    expect((await mine()).emailVerifiedAt).toEqual(emailVerifiedAt);
    expect(await actions()).toEqual(["PASSWORD_RESET"]);
  });

  it("the link is pressed while the reset is under way: keeps that date and its one audit row", async () => {
    await asked();
    const token = await link();
    const compute = bcrypt.hash.bind(bcrypt) as (p: string, c: number) => Promise<string>;
    vi.spyOn(bcrypt, "hash").mockImplementationOnce((async (p: string, c: number) => {
      expect((await press(token)).status).toBe(200);
      await change({ emailVerifiedAt: new Date(2026, 0, 1) });
      return compute(p, c);
    }) as never);
    expect(await reset("reset-token")).toMatchObject({ status: 200 });
    expect((await mine()).emailVerifiedAt).toEqual(new Date(2026, 0, 1));
    expect(await actions()).toEqual(["EMAIL_VERIFIED", "PASSWORD_RESET"]);
  });

  it("marking the address fails: the password is reset all the same", async () => {
    await asked();
    const update = User.updateOne.bind(User) as (...a: unknown[]) => unknown;
    vi.spyOn(User, "updateOne").mockImplementation(((...a: unknown[]) => {
      if (JSON.stringify(a[1]).includes("password")) return update(...a);
      throw new Error("down");
    }) as never);
    expect(await reset("reset-token")).toMatchObject({ status: 200 });
    expect(await bcrypt.compare("another horse 2", (await mine()).password)).toBe(true);
    expect(await actions()).toEqual(["PASSWORD_RESET"]);
  });

  it.each([
    ["a wrong token", {}, "wrong", undefined],
    ["an expired one", { resetPasswordExpiresAt: new Date(Date.now() - 1) }, "reset-token", undefined],
    ["a password that is refused", {}, "reset-token", "short"],
    ["a deleted account", { deletedAt: new Date() }, "reset-token", undefined],
  ])("%s sets nothing", async (_name, more, token, password) => {
    await asked(more);
    const before = await users();
    expect((await reset(token, password)).status).toBe(400);
    expect(await users()).toEqual(before);
    expect(await actions()).toEqual([]);
  });
});
