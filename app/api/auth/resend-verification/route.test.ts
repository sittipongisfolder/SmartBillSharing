import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Ticket #45: asking for the registration link again, and the limits it shares
// with register. Mocks: nodemailer, and lib/afterResponse.ts, whose tasks wait in a
// list until the test runs them. The routes, mongoose and the database are real.
const { sendMail, afterTasks } = vi.hoisted(() => ({ sendMail: vi.fn(), afterTasks: [] as Array<() => Promise<void>> }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/afterResponse", async (original) => {
  const { runLogged } = await original<typeof import("@/lib/afterResponse")>();
  return { afterResponse: (what: string, work: () => Promise<unknown>) => void afterTasks.push(() => runLogged(what, work)) };
});

import { DELETED_EMAIL_DOMAIN } from "@/lib/deletedUser";
import { hashToken } from "@/lib/tokens";
import AuditLog from "@/models/auditLog";
import EmailVerification from "@/models/emailVerification";
import RateLimit from "@/models/rateLimit";
import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST as register } from "@/app/api/register/route";
import { POST as verify } from "@/app/api/auth/verify-email/route";
import * as route from "@/app/api/auth/resend-verification/route";

const FORM = {
  username: "Ann",
  email: "ann@example.com",
  password: "correct horse 1",
  bank: "กสิกรไทย",
  bankAccountNumber: "1234567890",
  promptPayPhone: "0812345678",
};
const REGISTERED = { status: 202, body: { ok: true, message: "ตรวจอีเมลของคุณเพื่อยืนยันการสมัคร" } };
const HOUR = 60 * 60 * 1000;

/** Every call comes from its own address unless a test says otherwise, so only the limit under test counts. */
let caller = 0;
const from = (ip?: string) => ({ "x-forwarded-for": ip ?? `10.0.0.${(caller += 1)}` });
const exact = async (res: Response) => ({ status: res.status, text: await res.text() });
const ask = async (email: unknown = FORM.email, ip?: string) =>
  exact(await route.POST(new Request("http://localhost/api/auth/resend-verification", { method: "POST", headers: from(ip), body: JSON.stringify({ email }) })));
const signUp = async (more: object = {}, ip?: string) => {
  const res = await register(new NextRequest("http://localhost/api/register", { method: "POST", headers: from(ip), body: JSON.stringify({ ...FORM, ...more }) }));
  return { status: res.status, body: await res.json() };
};
const press = async (token: string, ip?: string) =>
  (await verify(new Request("http://localhost/api/auth/verify-email", { method: "POST", headers: from(ip), body: JSON.stringify({ token }) }))).status;
const runAfter = async () => {
  for (const task of afterTasks.splice(0)) await task();
};
/** Registered, and its mail left out of the count. */
const signedUp = async () => {
  await signUp();
  await runAfter();
  sendMail.mockClear();
};
const mails = () => sendMail.mock.calls.map(([mail]) => ({ to: mail.to.address as string, text: mail.text as string }));
const tokens = () => mails().map(({ text }) => /\/verify-email\?token=([\w-]+)/.exec(text)![1]);
const pending = () => EmailVerification.collection.find().toArray();
const counters = async () => Object.fromEntries((await RateLimit.find().lean()).map((r) => [r.key, r.count]));
const logged = () =>
  (["log", "info", "warn", "error"] as const).flatMap((level) => vi.mocked(console[level]).mock.calls.flat()).map((x) => (x instanceof Error ? x.stack : JSON.stringify(x))).join("\n");
/** The day's counter as it stands after `count` mails. */
const spentToday = (count: number) =>
  RateLimit.collection.insertOne({ key: "verification-mail:day", count, expiresAt: new Date(Date.now() + 24 * HOUR) } as never);

beforeAll(async () => {
  await startTestMongo();
  await Promise.all([User.init(), EmailVerification.init(), RateLimit.init()]);
}, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  afterTasks.length = 0;
  sendMail.mockReset().mockResolvedValue({});
  for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) vi.stubEnv(key, "test");
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("asking again for an address with a pending registration", () => {
  it("mails a new link for the same form; the older one stops working and the new one creates the account", async () => {
    await signUp();
    await runAfter();
    const [before] = await pending();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5 * HOUR });
    expect((await ask(" Ann@Example.com ")).status).toBe(200);
    await runAfter();

    const [row, ...others] = await pending();
    expect(others).toEqual([]);
    // Only the link is new: the typed form, its password and the account's id stay.
    expect(row).toEqual({ ...before, tokenHash: expect.any(String), expiresAt: new Date(Date.now() + 24 * HOUR) });
    expect(row.tokenHash).not.toBe(before.tokenHash);

    expect(mails().map((m) => m.to)).toEqual(["ann@example.com", "ann@example.com"]);
    expect(mails()[1].text).toContain("Name: Ann");
    expect(mails()[1].text).toContain("7890");
    const [old, fresh] = tokens();
    expect(await press(old)).toBe(400);
    expect(await User.countDocuments()).toBe(0);
    expect(await press(fresh)).toBe(200);
    expect(await User.findOne().lean()).toMatchObject({ name: "Ann", email: "ann@example.com" });
  });

  it("asked twice at once: one mail, and its link is the one that works", async () => {
    await signedUp();
    await Promise.all([ask(), ask()]);
    await Promise.all(afterTasks.splice(0).map((task) => task()));
    expect(mails().length).toBeGreaterThanOrEqual(1);
    expect(await pending()).toHaveLength(1);
    expect(await press(tokens().at(-1)!)).toBe(200);
  });

  it("a renewal that lost to another one mails nothing: its link would be dead", async () => {
    await signedUp();
    await ask();
    const read = EmailVerification.findOne.bind(EmailVerification);
    vi.spyOn(EmailVerification, "findOne").mockImplementationOnce(((...args: Parameters<typeof read>) => ({
      lean: async () => {
        const row = await read(...args).lean();
        await EmailVerification.collection.updateOne({}, { $set: { tokenHash: "renewed by the other" } });
        return row;
      },
    })) as never);
    await runAfter();
    expect(sendMail).not.toHaveBeenCalled();
    expect((await pending())[0].tokenHash).toBe("renewed by the other");
    // The registration's own mail is all that counts.
    expect(await counters()).toMatchObject({ "verification-mail:email:ann@example.com": 1, "verification-mail:day": 1 });
  });

  it("while the old link is being pressed: one account, one pair of audit rows, nothing left behind", async () => {
    await signUp();
    await runAfter();
    const create = User.create.bind(User);
    vi.spyOn(User, "create").mockImplementationOnce((async (doc: never) => {
      await ask();
      await runAfter();
      return create(doc);
    }) as never);
    expect(await press(tokens()[0])).toBe(200);
    expect(await pending()).toEqual([]);
    expect(await press(tokens()[1])).toBe(400);
    expect(await User.countDocuments()).toBe(1);
    expect((await AuditLog.find().sort({ _id: 1 }).lean()).map((r) => r.action)).toEqual(["USER_REGISTERED", "EMAIL_VERIFIED"]);
  });
});

describe("a mail that fails", () => {
  const failing = async () => {
    throw Object.assign(new Error("down"), { code: "ESOCKET" });
  };

  it("on send-again: the earlier link works again, until its own time", async () => {
    await signUp();
    await runAfter();
    const before = await pending();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + HOUR });
    sendMail.mockImplementationOnce(failing);
    await ask();
    await runAfter();
    expect(await pending()).toEqual(before);
    expect(await press(tokens()[1])).toBe(400);
    expect(await press(tokens()[0])).toBe(200);
  });

  it("on send-again, when the earlier link ran out meanwhile: the form stays and can be asked for again", async () => {
    await signUp();
    await runAfter();
    const [{ expiresAt }] = await pending();
    vi.useFakeTimers({ toFake: ["Date"], now: expiresAt.getTime() - 1000 });
    sendMail.mockImplementationOnce(async () => {
      vi.setSystemTime(expiresAt.getTime() + 1000);
      return failing();
    });
    await ask();
    await runAfter();
    await ask();
    await runAfter();
    expect(await press(tokens().at(-1)!)).toBe(200);
  });

  it("on send-again, when a newer form came meanwhile: that one stays", async () => {
    await signUp();
    await runAfter();
    sendMail.mockImplementationOnce(async () => {
      await signUp({ username: "Ann 2" });
      return failing();
    });
    await ask();
    const [task] = afterTasks.splice(0);
    await task();
    await runAfter();
    expect((await pending())[0].name).toBe("Ann 2");
    expect(await press(tokens().at(-1)!)).toBe(200);
  });

  it("on register: the new form stays, not the earlier one", async () => {
    await signUp();
    await runAfter();
    sendMail.mockImplementationOnce(failing);
    await signUp({ username: "Ann 2" });
    await runAfter();
    expect((await pending()).map((r) => r.name)).toEqual(["Ann 2"]);
    expect(await press(tokens()[0])).toBe(400);
  });
});

it("asking every 23 hours does not keep a form for ever: it is gone 7 days after the registration", async () => {
  await signUp();
  await runAfter();
  const start = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  for (let hours = 23; hours < 9 * 24; hours += 23) {
    vi.setSystemTime(start + hours * HOUR);
    await ask();
    await runAfter();
  }
  expect(mails()).toHaveLength(7);
  const [row] = await pending();
  expect(row.expiresAt.getTime()).toBeLessThanOrEqual(start + 7 * 24 * HOUR);
  // Registering again starts anew.
  await signUp();
  await ask();
  await runAfter();
  expect(mails()).toHaveLength(9);
});

describe("the answer tells nothing", () => {
  const old = { name: "Bob", password: "x", bank: "กรุงไทย", bankAccountNumber: "9999999999" };

  it("is the same, byte for byte, whatever the address is and whichever limit is reached, and is given before any of the work", async () => {
    await signUp();
    await runAfter();
    await User.collection.insertMany([
      { ...old, email: "missing@example.com" },
      { ...old, email: "null@example.com", emailVerifiedAt: null },
      { ...old, email: "verified@example.com", emailVerifiedAt: new Date() },
      { ...old, email: "suspended@example.com", disabledAt: new Date() },
      { ...old, email: "admin@example.com", role: "admin" },
    ] as never);
    sendMail.mockClear();
    const reads = [vi.spyOn(EmailVerification, "findOne"), vi.spyOn(EmailVerification, "updateOne"), vi.spyOn(User, "findOne"), vi.spyOn(User, "exists")];

    const answers = [];
    for (const email of ["ann@example.com", "nobody@example.com", "missing@example.com", "null@example.com", "verified@example.com", "suspended@example.com", "admin@example.com", `deleted-1${DELETED_EMAIL_DOMAIN}`]) {
      const keysBefore = Object.keys(await counters()).length;
      answers.push(await ask(email));
      // The caller's own counter is the only thing written before the answer.
      expect(Object.keys(await counters()).length).toBe(keysBefore + 1);
    }
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
    expect(afterTasks).toHaveLength(answers.length);

    await runAfter();
    // Only the address with a pending registration is mailed: an old account never is.
    expect(mails().map((m) => m.to)).toEqual(["ann@example.com"]);
    expect(await pending()).toHaveLength(1);

    for (let i = 0; i < 4; i += 1) answers.push(await ask());
    await runAfter();
    for (let i = 0; i < 12; i += 1) answers.push(await ask("ann@example.com", "10.9.9.9"));
    await RateLimit.collection.deleteMany({});
    await spentToday(300);
    answers.push(await ask());
    await runAfter();
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0].status).toBe(200);
    expect(JSON.parse(answers[0].text)).toEqual({ ok: true, message: expect.stringMatching(/[฀-๿]/) });
  });

  it("does not wait for the mail, and a failed one is logged without the link or the address", async () => {
    await signedUp();
    sendMail.mockImplementation(async ({ text }) => {
      throw Object.assign(new Error(text), { code: "ESOCKET" });
    });
    expect((await ask()).status).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
    await runAfter();
    expect(logged()).toContain("ESOCKET");
    expect(logged()).not.toContain(tokens()[0]);
    expect(logged()).not.toContain("ann@example.com");
    expect(await pending()).toHaveLength(1);
  });

  it("an expired registration is gone, though its row may still be there", async () => {
    await signedUp();
    const [row] = await pending();
    await EmailVerification.collection.updateOne({}, { $set: { expiresAt: new Date(Date.now() - 1) } });
    await ask();
    await runAfter();
    expect(sendMail).not.toHaveBeenCalled();
    expect((await pending())[0].tokenHash).toBe(row.tokenHash);
  });

  it.each([undefined, "", "ann", { $ne: null }, 7, "a,ann@example.com"])("%j is no address: 400, nothing counted or done", async (email) => {
    await signedUp();
    const before = await counters();
    expect((await ask(email === undefined ? null : email)).status).toBe(400);
    expect(await counters()).toEqual(before);
    expect(afterTasks).toHaveLength(0);
  });

  it("production with no SMTP: 503 for every address, and the link already mailed stays", async () => {
    await signUp();
    await runAfter();
    const before = [await pending(), await counters()];
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SMTP_HOST", "");
    const [known, unknown] = [await ask(), await ask("nobody@example.com")];
    expect(known.status).toBe(503);
    expect(unknown).toEqual(known);
    expect(afterTasks).toHaveLength(0);
    expect([await pending(), await counters()]).toEqual(before);
  });
});

describe("no more than 3 mails per address in an hour, from register and send-again together", () => {
  it("the fourth is not sent and answers the same: send-again changes nothing, a new registration takes the place of the old", async () => {
    await signUp();
    await runAfter();
    const first = await ask();
    await runAfter();
    await ask();
    await runAfter();
    expect(mails()).toHaveLength(3);
    expect(await ask()).toEqual(first);
    await runAfter();
    expect(mails()).toHaveLength(3);
    const [row] = await pending();
    expect(row.tokenHash).toBe(hashToken(tokens()[2]));

    // A corrected account number: the link in the inbox must not create the account with the old one.
    expect(await signUp({ bankAccountNumber: "5555555555" })).toEqual(REGISTERED);
    await runAfter();
    expect(mails()).toHaveLength(3);
    expect(await press(tokens()[2])).toBe(400);
    expect(await User.countDocuments()).toBe(0);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + HOUR + 1000 });
    await ask();
    await runAfter();
    expect(mails()).toHaveLength(4);
    expect(await press(tokens()[3])).toBe(200);
    expect((await User.findOne().lean())?.bankAccountNumber).toBe("5555555555");
  });

  it("works again after an hour, for another address at once", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    for (let i = 0; i < 4; i += 1) await signUp();
    await signUp({ email: "cat@example.com" });
    await runAfter();
    expect(mails().map((m) => m.to)).toEqual([...Array(3).fill("ann@example.com"), "cat@example.com"]);
    vi.setSystemTime(start + HOUR - 1000);
    await ask();
    await runAfter();
    expect(mails()).toHaveLength(4);
    vi.setSystemTime(start + HOUR + 1000);
    await ask();
    await runAfter();
    expect(mails()).toHaveLength(5);
  });

  it("four registrations at once: three mails at most", async () => {
    const answers = await Promise.all([signUp(), signUp(), signUp(), signUp()]);
    expect(answers).toEqual(Array(4).fill(REGISTERED));
    await Promise.all(afterTasks.splice(0).map((task) => task()));
    expect(mails()).toHaveLength(3);
    expect(await pending()).toHaveLength(1);
  });

  it("asking for an address with nothing pending uses up nothing: its owner can still register", async () => {
    for (let i = 0; i < 5; i += 1) await ask();
    await runAfter();
    expect(Object.keys(await counters()).filter((key) => key.startsWith("verification-mail"))).toEqual([]);
    await signUp();
    await runAfter();
    expect(mails()).toHaveLength(1);
  });

  it("a form that is not mailed is kept for later when no mailed link is waiting; the latest such form wins", async () => {
    for (let i = 0; i < 3; i += 1) await signUp();
    await runAfter();
    expect(await press(tokens()[2])).toBe(200);
    await User.deleteMany({});
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    await signUp({ username: "Tpyo" });
    await signUp({ username: "Ann 2" });
    await runAfter();
    expect(mails()).toHaveLength(3);
    expect((await pending()).map((r) => r.name)).toEqual(["Ann 2"]);
    vi.setSystemTime(start + HOUR + 1000);
    await ask();
    await runAfter();
    expect(mails()).toHaveLength(4);
    expect(await press(tokens()[3])).toBe(200);
    expect((await User.findOne().lean())?.name).toBe("Ann 2");
  });

  it("an expired form does not stand in the way of a new one", async () => {
    await signedUp();
    await EmailVerification.collection.updateOne({}, { $set: { expiresAt: new Date(Date.now() - 1) } });
    await RateLimit.collection.updateOne({ key: "verification-mail:day" }, { $set: { count: 300 } }, { upsert: true });
    expect(await signUp({ username: "Ann 2" })).toEqual(REGISTERED);
    await runAfter();
    expect((await pending()).map((r) => r.name)).toEqual(["Ann 2"]);
  });
});

describe("the daily budget of 300 mails", () => {
  it("the 300th is sent; after it register and send-again send nothing, answer the same, and the next day works", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    await spentToday(299);
    expect(await signUp()).toEqual(REGISTERED);
    await runAfter();
    expect(mails()).toHaveLength(1);

    expect(await signUp({ email: "cat@example.com", username: "Cat" })).toEqual(REGISTERED);
    await ask();
    await runAfter();
    expect(mails()).toHaveLength(1);
    expect(logged()).toContain("daily");
    expect(logged()).not.toContain("example.com");
    // Not sent, so not counted against the address either. The link that went out still works.
    expect((await counters())["verification-mail:email:cat@example.com"]).toBeUndefined();
    expect(await press(tokens()[0])).toBe(200);

    vi.setSystemTime(start + 23 * HOUR + 59 * 60_000);
    await RateLimit.collection.updateOne({ key: "verification-mail:day" }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    await ask("cat@example.com");
    await runAfter();
    expect(mails().map((m) => m.to)).toEqual(["ann@example.com", "cat@example.com"]);
  });

  it("a mail that the address limit stops does not use the budget: one address cannot burn it", async () => {
    for (let i = 0; i < 6; i += 1) await signUp();
    for (let i = 0; i < 6; i += 1) await ask();
    await runAfter();
    expect(mails()).toHaveLength(3);
    expect((await counters())["verification-mail:day"]).toBe(3);
  });
});

describe("the limits per caller", () => {
  it("send-again: the 11th in an hour from one address does nothing", async () => {
    for (let i = 0; i < 10; i += 1) await ask("nobody@example.com", "10.1.1.1");
    await signedUp();
    await ask("ann@example.com", "10.1.1.1");
    await runAfter();
    expect(sendMail).not.toHaveBeenCalled();
    await ask("ann@example.com", "10.1.1.2");
    await runAfter();
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("confirming: the 21st press in an hour is told to wait, and its link is not used up", async () => {
    await signUp();
    await runAfter();
    for (let i = 0; i < 20; i += 1) expect(await press("wrong", "10.1.1.1")).toBe(400);
    const before = await pending();
    const res = await verify(new Request("http://localhost", { method: "POST", headers: from("10.1.1.1"), body: JSON.stringify({ token: tokens()[0] }) }));
    expect(res.status).toBe(429);
    expect((await res.json()).message).toMatch(/นาที/);
    expect(await pending()).toEqual(before);
    expect(await User.countDocuments()).toBe(0);
    expect(await press(tokens()[0], "10.1.1.2")).toBe(200);
  });
});

it("when the counters cannot be read or written, mail still goes, as with the other limits", async () => {
  const down = (() => {
    throw new Error("down");
  }) as never;
  for (const method of ["findOne", "findOneAndUpdate", "deleteOne"] as const) vi.spyOn(RateLimit, method).mockImplementation(down);
  expect(await signUp()).toEqual(REGISTERED);
  await runAfter();
  expect((await ask()).status).toBe(200);
  await runAfter();
  expect(mails()).toHaveLength(2);
  expect(await press(tokens()[1])).toBe(200);
});

it("keeps ids in place: one pending registration per address, one record per old account", async () => {
  const userId = new mongoose.Types.ObjectId();
  const row = (more: object) => ({ kind: "confirm", email: "x@example.com", userId, tokenHash: String(Math.random()), expiresAt: new Date(), ...more });
  await EmailVerification.collection.insertOne(row({}) as never);
  await expect(EmailVerification.collection.insertOne(row({}) as never)).rejects.toThrow(/E11000/);
  // A pending registration for the same address is another thing, and has no userId.
  await EmailVerification.collection.insertOne(row({ kind: "register", userId: undefined }) as never);
  await EmailVerification.collection.insertOne(row({ kind: "register", email: "y@example.com", userId: undefined }) as never);
});
