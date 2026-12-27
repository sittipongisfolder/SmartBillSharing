import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Ticket #6: pressing the button on the mailed link's page creates the account.
// Each token comes from the real register route and the mail it sends. Mocks:
// nodemailer, and lib/afterResponse.ts, whose tasks run when the test says so.
const { sendMail, afterTasks } = vi.hoisted(() => ({ sendMail: vi.fn(), afterTasks: [] as Array<() => Promise<void>> }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/afterResponse", async (original) => {
  const { runLogged } = await original<typeof import("@/lib/afterResponse")>();
  return { afterResponse: (what: string, work: () => Promise<unknown>) => void afterTasks.push(() => runLogged(what, work)) };
});

import { authOptions } from "@/lib/authOptions";
import { messageFrom } from "@/lib/client/api";
import { eraseAccount } from "@/lib/eraseAccount";
import AuditLog from "@/models/auditLog";
import EmailVerification from "@/models/emailVerification";
import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST as register } from "@/app/api/register/route";
import * as route from "@/app/api/auth/verify-email/route";

const PASSWORD = "correct horse 1";
const FORM = {
  username: "Ann",
  email: "ann@example.com",
  password: PASSWORD,
  bank: "กสิกรไทย",
  bankAccountNumber: "1234567890",
  promptPayPhone: "0812345678",
};
const INVALID = "ลิงก์ไม่ถูกต้องหรือหมดอายุแล้ว";

/** Registers as the page does and gives the token of the mailed link. */
async function link(more: object = {}): Promise<string> {
  sendMail.mockClear();
  const res = await register(new NextRequest("http://localhost/api/register", { method: "POST", body: JSON.stringify({ ...FORM, ...more }) }));
  expect(res.status).toBe(202);
  for (const task of afterTasks.splice(0)) await task();
  return /\/verify-email\?token=([\w-]+)/.exec(sendMail.mock.calls[0][0].text)![1];
}
async function press(token: unknown) {
  const res = await route.POST(new Request("http://localhost/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) }));
  return { status: res.status, body: (await res.json()) as { ok: boolean; reason?: string; field?: string; message: string } };
}
const signIn = (username: string, password: string) => {
  const provider = authOptions.providers[0] as unknown as {
    options: { authorize: (c: Record<string, string>, req: { headers: Record<string, string> }) => Promise<unknown> };
  };
  return provider.options.authorize({ username, password }, { headers: {} });
};
const actions = async () => (await AuditLog.find().sort({ _id: 1 }).lean()).map((r) => r.action);
const accounts = () => User.collection.find().toArray();
const pending = () => EmailVerification.collection.find().toArray();
const someone = (more: object) =>
  User.collection.insertOne({ name: "Bob", email: "bob@example.com", password: "x", bank: "กรุงไทย", bankAccountNumber: "9999999999", ...more } as never);

beforeAll(async () => {
  await startTestMongo();
  await Promise.all([User.init(), EmailVerification.init()]);
}, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  afterTasks.length = 0;
  sendMail.mockReset().mockResolvedValue({});
  for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) vi.stubEnv(key, "test");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("pressing the button", () => {
  it("creates one User from the form, verified, who can sign in with the registered password", async () => {
    const token = await link();
    expect(await signIn(FORM.email, PASSWORD)).toBeNull();
    await AuditLog.deleteMany({});
    const before = Date.now();

    expect(await press(token)).toMatchObject({ status: 200, body: { ok: true } });

    const [user, ...others] = await accounts();
    expect(others).toEqual([]);
    expect(user).toMatchObject({
      name: "Ann", email: "ann@example.com", bank: "กสิกรไทย", bankAccountNumber: "1234567890", promptPayPhone: "0812345678", role: "user",
      emailVerifiedAt: expect.any(Date), createdAt: expect.any(Date),
    });
    expect(user.emailVerifiedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(await pending()).toEqual([]);

    const rows = await AuditLog.find().sort({ _id: 1 }).lean();
    const by = { actorId: String(user._id), actorEmail: "ann@example.com", targetType: "user", targetId: String(user._id) };
    expect(rows).toMatchObject([{ action: "USER_REGISTERED", ...by }, { action: "EMAIL_VERIFIED", ...by }]);
    expect(JSON.stringify([rows, user])).not.toContain(token);

    expect(await signIn(FORM.email, PASSWORD)).toMatchObject({ id: String(user._id), role: "user" });
  });

  it("stores no PromptPay number when the form had none, so two such people can register", async () => {
    await press(await link({ promptPayPhone: "" }));
    await press(await link({ username: "Cat", email: "cat@example.com", bankAccountNumber: "2222222222", promptPayPhone: "" }));
    const users = await accounts();
    expect(users.map((u) => u.name)).toEqual(["Ann", "Cat"]);
    for (const user of users) expect(user).not.toHaveProperty("promptPayPhone");
  });

  it("counts by POST only: the route answers no other method", () => {
    expect(Object.keys(route).filter((name) => /^[A-Z]+$/.test(name))).toEqual(["POST"]);
  });

  it("makes one User when it is pressed several times at the same moment", async () => {
    const token = await link();
    const answers = await Promise.all([press(token), press(token), press(token), press(token)]);
    // Each found the account made, or came after it: none is told that something was taken.
    expect(answers.map((a) => a.body.reason ?? "ok").filter((r) => r !== "invalid")).toContain("ok");
    expect(answers.map((a) => a.body.reason ?? "ok").filter((r) => !["ok", "invalid"].includes(r))).toEqual([]);
    expect(await accounts()).toHaveLength(1);
    expect(await actions()).toEqual(["USER_REGISTERED", "EMAIL_VERIFIED"]);
  });

  it("works for an address that a deleted account had", async () => {
    await press(await link());
    const [first] = await accounts();
    expect(await eraseAccount(String(first._id))).toMatchObject({ ok: true });
    expect(await press(await link())).toMatchObject({ status: 200 });
    expect((await accounts()).map((u) => Boolean(u.deletedAt))).toEqual([true, false]);
  });
});

describe("a link that does not work creates nothing", () => {
  const refuses = async (token: unknown) => {
    const before = [await accounts(), await pending(), await actions()];
    const { status, body } = await press(token);
    expect({ status, body }).toEqual({ status: 400, body: { ok: false, reason: "invalid", message: INVALID } });
    // The page shows what messageFrom reads.
    expect(messageFrom(body, status)).toBe(INVALID);
    expect([await accounts(), await pending(), await actions()]).toEqual(before);
  };

  it("used", async () => {
    const token = await link();
    await press(token);
    await refuses(token);
  });

  it("replaced by a newer one, which works", async () => {
    const old = await link();
    const newer = await link({ username: "Ann 2" });
    await refuses(old);
    expect(await press(newer)).toMatchObject({ status: 200 });
    expect((await accounts())[0].name).toBe("Ann 2");
  });

  it.each(["", "no-such-token", { $ne: null }, null, 7, ["a"]])("unknown: %j", async (token) => {
    await link();
    await refuses(token);
  });

  it("a body that is not JSON", async () => {
    await link();
    const res = await route.POST(new Request("http://localhost", { method: "POST", body: "token" }));
    expect(res.status).toBe(400);
    expect(await accounts()).toEqual([]);
  });

  // MongoDB removes an expired row up to a minute late: the route has to look at the time.
  it("expired: at the very millisecond and after it, though the row is still there; just before it works", async () => {
    const token = await link();
    const [{ expiresAt }] = await pending();
    vi.useFakeTimers({ toFake: ["Date"], now: expiresAt });
    try {
      await refuses(token);
      vi.setSystemTime(expiresAt.getTime() + 1000);
      await refuses(token);
      vi.setSystemTime(expiresAt.getTime() - 1);
      expect(await press(token)).toMatchObject({ status: 200 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("something was taken between registering and confirming", () => {
  const rows: Array<[string, object, string, string]> = [
    ["the username", { name: "Ann" }, "name", "ชื่อผู้ใช้นี้ถูกใช้งานแล้ว"],
    ["the account number", { bankAccountNumber: "1234567890" }, "bankAccountNumber", "เลขบัญชีธนาคารนี้ถูกใช้งานแล้ว"],
    ["the PromptPay number", { promptPayPhone: "0812345678" }, "promptPayPhone", "PromptPay เบอร์นี้ถูกใช้งานแล้ว"],
    ["the email", { email: "ann@example.com" }, "email", "อีเมลนี้ถูกใช้งานแล้ว"],
    ["the email, by a suspended account", { email: "ann@example.com", disabledAt: new Date() }, "email", "อีเมลนี้ถูกใช้งานแล้ว"],
  ];

  it.each(rows)("%s: names it, creates nothing, and the link is spent", async (_name, more, field, message) => {
    const token = await link();
    await someone(more);
    const before = await accounts();
    const { status, body } = await press(token);
    expect({ status, body }).toEqual({ status: 400, body: { ok: false, reason: "taken", field, message } });
    expect(messageFrom(body, status)).toBe(message);
    expect(await accounts()).toEqual(before);
    expect(await pending()).toEqual([]);
    expect(await actions()).toEqual([]);
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "invalid" } });
  });

  it.each(rows.slice(2, 4))("%s, after the check and before the account is stored: the same", async (_name, more, field, message) => {
    const token = await link();
    const create = User.create.bind(User);
    vi.spyOn(User, "create").mockImplementationOnce((async (doc: never) => {
      await someone(more);
      return create(doc);
    }) as never);
    expect(await press(token)).toEqual({ status: 400, body: { ok: false, reason: "taken", field, message } });
    expect((await accounts()).map((u) => u.name)).toEqual(["Bob"]);
    expect(await pending()).toEqual([]);
  });
});

/** Lets `meanwhile` happen just before the next call of a model's method, or just after it was carried out. */
function around(model: object, method: string, when: "before" | "after", meanwhile: () => Promise<unknown>) {
  const statics = model as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = statics[method].bind(model);
  vi.spyOn(statics, method).mockImplementationOnce(async (...args) => {
    if (when === "before") await meanwhile();
    const result = await original(...args);
    if (when === "after") await meanwhile();
    return result;
  });
}
const BOTH_ROWS = ["USER_REGISTERED", "EMAIL_VERIFIED"];

describe("the database fails, or the answer is lost, while the link is pressed", () => {
  const down = () => Object.assign(new Error("connection closed"), { name: "MongoNetworkError" });
  const fail = async () => { throw down(); };
  const failed = async (token: string) => {
    const { status, body } = await press(token);
    expect(status).toBe(500);
    expect(body).toMatchObject({ ok: false, reason: "retry" });
    expect(messageFrom(body, status)).toBe(body.message);
  };

  it.each([
    ["reading the row", () => vi.spyOn(EmailVerification, "findOne").mockImplementationOnce((() => { throw down(); }) as never), 0],
    ["checking what is taken", () => vi.spyOn(User, "exists").mockImplementationOnce((() => { throw down(); }) as never), 0],
    ["creating the account", () => around(User, "create", "before", fail), 0],
    ["creating the account, its answer lost", () => around(User, "create", "after", fail), 1],
    ["removing the row", () => around(EmailVerification, "deleteOne", "before", fail), 1],
  ])("at %s: the link stays, and the next press finishes with one account and one pair of audit rows", async (_name, breakIt, made) => {
    const token = await link();
    const row = await pending();
    breakIt();
    await failed(token);
    expect(await pending()).toEqual(row);
    expect(await accounts()).toHaveLength(made);
    expect(await actions()).toEqual([]);

    expect(await press(token)).toMatchObject({ status: 200, body: { ok: true } });
    expect(await accounts()).toHaveLength(1);
    expect(await actions()).toEqual(BOTH_ROWS);
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "invalid" } });
  });

  // The one gap: no press can know that the row it does not find was its own.
  it("at removing the row, its answer lost: the account is there and works, only the audit rows are missing", async () => {
    const token = await link();
    around(EmailVerification, "deleteOne", "after", fail);
    await failed(token);
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "invalid" } });
    expect(await signIn(FORM.email, PASSWORD)).toMatchObject({ role: "user" });
  });

  it("writes neither the token nor the form to the log", async () => {
    const token = await link();
    vi.spyOn(User, "create").mockImplementationOnce((async () => {
      throw Object.assign(down(), { keyValue: { email: FORM.email }, token });
    }) as never);
    await failed(token);
    const log = vi.mocked(console.error).mock.calls.flat().map((x) => (x instanceof Error ? `${x.stack}${JSON.stringify(x)}` : JSON.stringify(x))).join();
    expect(log).toContain("MongoNetworkError");
    for (const secret of [token, FORM.email, FORM.bankAccountNumber]) expect(log).not.toContain(secret);
  });
});

describe("something else happens while the link is pressed", () => {
  it.each([["before", "create"], ["after", "create"]] as const)("a second press finishes %s the first one's %s: both succeed, one account, one pair of audit rows", async (when, method) => {
    const token = await link();
    around(User, method, when, async () => expect(await press(token)).toMatchObject({ status: 200 }));
    expect(await press(token)).toMatchObject({ status: 200 });
    expect(await accounts()).toHaveLength(1);
    expect(await pending()).toEqual([]);
    expect(await actions()).toEqual(BOTH_ROWS);
  });

  it("the first press stores the account between the second one's two checks: nothing counts as taken", async () => {
    const token = await link();
    around(User, "exists", "before", async () => expect(await press(token)).toMatchObject({ status: 200 }));
    expect(await press(token)).toMatchObject({ status: 200 });
    expect(await accounts()).toHaveLength(1);
    expect(await actions()).toEqual(BOTH_ROWS);
  });

  it("the person registers again between reading and creating: one account, its audit rows, and the newer link names the email", async () => {
    const old = await link();
    let newer = "";
    around(User, "create", "before", async () => { newer = await link({ username: "Ann 2" }); });
    expect(await press(old)).toMatchObject({ status: 200 });
    expect((await accounts()).map((u) => u.name)).toEqual(["Ann"]);
    expect(await actions()).toEqual(BOTH_ROWS);
    expect((await pending()).map((r) => r.name)).toEqual(["Ann 2"]);

    expect(await press(newer)).toMatchObject({ status: 400, body: { reason: "taken", field: "email" } });
    expect(await accounts()).toHaveLength(1);
    expect(await pending()).toEqual([]);
  });

  it("something is taken and the person registers again: only the old row would go, the newer stays and works", async () => {
    const old = await link();
    await someone({ name: "Ann" });
    let newer = "";
    around(EmailVerification, "deleteOne", "before", async () => { newer = await link({ username: "Ann 2" }); });
    expect(await press(old)).toMatchObject({ status: 400, body: { field: "name" } });
    expect(await press(newer)).toMatchObject({ status: 200 });
  });

  it("an Admin deletes the account before the row was removed: the link does not bring it back", async () => {
    const token = await link();
    const [row] = await pending();
    around(EmailVerification, "deleteOne", "before", async () => { throw new Error("killed"); });
    expect((await press(token)).status).toBe(500);
    const [{ _id }] = await accounts();
    expect(await eraseAccount(String(_id))).toMatchObject({ ok: true });
    expect(await pending()).toEqual([]);
    // Also for a press that had read the row before the deletion.
    await EmailVerification.collection.insertOne(row);
    await AuditLog.deleteMany({});
    const before = await accounts();
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "invalid" } });
    expect(await accounts()).toEqual(before);
    expect(await pending()).toEqual([]);
    expect(await actions()).toEqual([]);
  });

  it("the account is made and deleted between reading and creating: it does not come back", async () => {
    const token = await link();
    around(User, "create", "before", async () => {
      await press(token);
      await eraseAccount(String((await accounts())[0]._id));
    });
    expect(await press(token)).toMatchObject({ status: 400, body: { reason: "invalid" } });
    expect((await accounts()).map((u) => Boolean(u.deletedAt))).toEqual([true]);
  });
});

describe("accounts from before, which never confirmed an address", () => {
  it.each([
    ["no emailVerifiedAt field", {}, { role: "user" }],
    ["emailVerifiedAt null", { emailVerifiedAt: null }, { role: "user" }],
    ["no role field", { role: undefined }, { role: "user" }],
    ["an old Admin", { role: "admin" }, { role: "admin" }],
  ])("%s: signs in as before", async (_name, more, expected) => {
    await someone({ role: "user", password: await bcrypt.hash(PASSWORD, 4), ...more });
    expect(await signIn("bob@example.com", PASSWORD)).toMatchObject(expected);
  });

  it("a suspended one is still refused", async () => {
    await someone({ password: await bcrypt.hash(PASSWORD, 4), disabledAt: new Date() });
    await expect(signIn("bob@example.com", PASSWORD)).rejects.toThrow("AccountSuspended");
  });
});

it("erasing an account removes a pending registration left for its address, and no other", async () => {
  const id = new mongoose.Types.ObjectId();
  await link();
  await link({ username: "Cat", email: "cat@example.com", bankAccountNumber: "2222222222", promptPayPhone: "" });
  await someone({ _id: id, email: "ann@example.com" });
  expect(await eraseAccount(String(id))).toMatchObject({ ok: true });
  expect((await pending()).map((r) => r.email)).toEqual(["cat@example.com"]);
});
