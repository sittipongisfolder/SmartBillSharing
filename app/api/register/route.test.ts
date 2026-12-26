import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Ticket #6: register stores the form and mails a link; it creates no account.
// Mocks: nodemailer (nothing leaves the machine) and Next's after(), whose tasks
// wait in a list until the test runs them. The route, the mail templates,
// mongoose and the database are real.
const { sendMail, afterTasks } = vi.hoisted(() => ({ sendMail: vi.fn(), afterTasks: [] as Array<() => Promise<void>> }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => void afterTasks.push(task),
}));

import { hashToken } from "@/lib/tokens";
import EmailVerification from "@/models/emailVerification";
import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST } from "@/app/api/register/route";

const PASSWORD = "correct horse 1";
const FORM = {
  username: "Ann",
  email: "ann@example.com",
  password: PASSWORD,
  bank: "กสิกรไทย",
  bankAccountNumber: "1234567890",
  promptPayPhone: "0812345678",
};
const ANSWER = { status: 202, body: { ok: true, message: "ตรวจอีเมลของคุณเพื่อยืนยันการสมัคร" } };
const HOUR = 60 * 60 * 1000;

const register = async (more: object = {}) => {
  const res = await POST(new NextRequest("http://localhost/api/register", { method: "POST", body: JSON.stringify({ ...FORM, ...more }) }));
  return { status: res.status, body: await res.json() };
};
const runAfter = async () => {
  for (const task of afterTasks.splice(0)) await task();
};
const pending = () => EmailVerification.collection.find().toArray();
const tokenIn = (text: string) => /\/verify-email\?token=([\w-]+)/.exec(text)?.[1] ?? "";
/** Every stored row, with the counters of the rate limits too. */
async function stored() {
  const out: Record<string, unknown[]> = {};
  for (const c of await mongoose.connection.db!.collections()) {
    const rows = await c.find().toArray();
    if (rows.length > 0) out[c.collectionName] = rows;
  }
  return out;
}
const withoutLimits = async () => {
  const all = await stored();
  delete all.ratelimits;
  return all;
};
/** All that was written to the server log. */
const logged = () =>
  (["log", "info", "warn", "error"] as const)
    .flatMap((level) => vi.mocked(console[level]).mock.calls.flat())
    .map((part) => (part instanceof Error ? `${part.stack} ${JSON.stringify(part)}` : typeof part === "string" ? part : JSON.stringify(part)))
    .join("\n");

beforeAll(async () => {
  await startTestMongo();
  await Promise.all([User.init(), EmailVerification.init()]);
}, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  afterTasks.length = 0;
  sendMail.mockReset().mockResolvedValue({});
  vi.stubEnv("NEXTAUTH_URL", "https://smartbill.example");
  for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) vi.stubEnv(key, "test");
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a valid registration", () => {
  it("creates no User and no audit row, and stores the form for 24 hours with the password and the token hashed", async () => {
    const before = Date.now();
    expect(await register({ email: " Ann@Example.com " })).toEqual(ANSWER);
    await runAfter();

    const [row, ...others] = await pending();
    expect(others).toEqual([]);
    const token = tokenIn(sendMail.mock.calls[0][0].text);
    expect(row).toEqual({
      _id: expect.any(mongoose.Types.ObjectId),
      kind: "register",
      email: "ann@example.com",
      accountId: expect.any(mongoose.Types.ObjectId),
      tokenHash: hashToken(token),
      expiresAt: expect.any(Date),
      name: "Ann",
      passwordHash: expect.stringMatching(/^\$2[aby]\$12\$/),
      bank: "กสิกรไทย",
      bankAccountNumber: "1234567890",
      promptPayPhone: "0812345678",
    });
    expect(await bcrypt.compare(PASSWORD, row.passwordHash)).toBe(true);
    expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 24 * HOUR);
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 24 * HOUR);

    const all = await withoutLimits();
    expect(Object.keys(all)).toEqual(["emailverifications"]);
    expect(JSON.stringify(await stored())).not.toContain(token);
    expect(JSON.stringify(all)).not.toContain(PASSWORD);
  });

  it("mails the link to the address, with the name and the end of the account number only", async () => {
    await register();
    await runAfter();
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.to).toEqual({ name: "", address: "ann@example.com" });
    for (const part of [mail.text, mail.html]) {
      expect(part).toMatch(/https:\/\/smartbill\.example\/verify-email\?token=[\w-]{43}/);
      expect(part).toContain("Ann");
      expect(part).toContain("7890");
      expect(part).toContain("24 hours");
      expect(part).not.toContain("1234567890");
      expect(part).not.toContain(PASSWORD);
    }
  });

  it("puts a typed name in the mail as text: no HTML and no lines of its own", async () => {
    await register({ username: '<a href="https://bad.example">win</a>\n\nOpen this' });
    await runAfter();
    const { html, text } = sendMail.mock.calls[0][0];
    expect(html).not.toContain('<a href="https://bad.example"');
    expect(html).toContain("&lt;a href=&quot;https://bad.example&quot;&gt;win&lt;/a&gt; Open this");
    expect(text).toContain("</a> Open this");
  });

  it("answers before the mail is sent, without the token", async () => {
    sendMail.mockReturnValue(new Promise(() => {})); // never sent
    const answer = await register();
    expect(answer).toEqual(ANSWER);
    expect(sendMail).not.toHaveBeenCalled();
    expect(afterTasks).toHaveLength(1);
  });

  it("has a TTL index that removes the row, and one row per address", async () => {
    const indexes = await EmailVerification.collection.indexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }));
    expect(indexes).toContainEqual(expect.objectContaining({ key: { tokenHash: 1 }, unique: true }));
  });
});

describe("registering again before the link was pressed", () => {
  it("replaces the whole earlier form and its link", async () => {
    await register();
    const [first] = await pending();
    await register({ username: "Ann 2", promptPayPhone: undefined });
    const rows = await pending();
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Ann 2");
    expect(rows[0]).not.toHaveProperty("promptPayPhone");
    expect(rows[0].tokenHash).not.toBe(first.tokenHash);
    // The row keeps its _id: the id of the account to be made has to be new.
    expect(rows[0]._id).toEqual(first._id);
    expect(rows[0].accountId).not.toEqual(first.accountId);
  });

  it("keeps one row when the form is sent several times at once", async () => {
    const answers = await Promise.all([register(), register(), register(), register()]);
    expect(answers).toEqual([ANSWER, ANSWER, ANSWER, ANSWER]);
    expect(await pending()).toHaveLength(1);
  });
});

it("a save that lost to another one at the same moment is tried again", async () => {
  vi.spyOn(EmailVerification, "replaceOne").mockImplementationOnce((async () => {
    throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
  }) as never);
  expect(await register()).toEqual(ANSWER);
  expect(await pending()).toHaveLength(1);
});

describe("mail that cannot be sent", () => {
  it("a failed send answers success, keeps the row, and logs the failure without the token", async () => {
    sendMail.mockImplementation(async ({ text }) => {
      throw Object.assign(new Error(`552 refused: ${text}`), { code: "EMESSAGE", response: text });
    });
    expect(await register()).toEqual(ANSWER);
    await runAfter();
    const token = tokenIn(sendMail.mock.calls[0][0].text);
    expect(token).toHaveLength(43);
    expect(await pending()).toHaveLength(1);
    expect(logged()).toContain("EMESSAGE");
    expect(logged()).not.toContain(token);
  });

  it("production with no SMTP answers 503 in Thai and writes nothing, not even a counter", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SMTP_HOST", "");
    const { status, body } = await register();
    expect(status).toBe(503);
    expect(body.error).toContain("ระบบอีเมลยังไม่พร้อม");
    expect(await stored()).toEqual({});
    expect(afterTasks).toHaveLength(0);
  });

  it("production with SMTP registers, and the token is not in the log", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await register()).toEqual(ANSWER);
    await runAfter();
    expect(logged()).not.toContain(tokenIn(sendMail.mock.calls[0][0].text));
  });

  it("locally with no SMTP the link is printed in the server log", async () => {
    vi.stubEnv("SMTP_HOST", "");
    expect(await register()).toEqual(ANSWER);
    await runAfter();
    expect(sendMail).not.toHaveBeenCalled();
    expect(logged()).toContain("Email preview for ann@example.com");
    expect(hashToken(tokenIn(logged()))).toBe((await pending())[0].tokenHash);
  });
});

describe("an address that would be mailed as another one", () => {
  it.each([
    "victim@example.com,x.y", "a,victim@example.com", "b;victim@example.com", "<victim@example.com>.x", "q<victim@example.com>",
    "(c)victim@example.com", '"victim@example.com', "[victim@example.com", "a]victim@example.com", "a\\victim@example.com", "a:victim@example.com",
    "a)victim@example.com", "vic\u0001tim@example.com", "victim@mail.example\u3002com", "victim@exam\u200bple.com",
  ])("%j: 400, nothing stored, no mail", async (email) => {
    expect(await register({ email })).toEqual({ status: 400, body: { error: "รูปแบบอีเมลไม่ถูกต้อง" } });
    expect(await stored()).toEqual({});
    expect(afterTasks).toHaveLength(0);
  });

  it.each(["ann.b+bills_1-x@mail.example.co.th", "o'neil@example.com", "ส้ม@example.com", "ann@ไทย.ไทย"])("%j is an ordinary one: stored and mailed as typed", async (email) => {
    expect(await register({ email })).toEqual(ANSWER);
    await runAfter();
    expect((await pending())[0].email).toBe(email);
    expect(sendMail.mock.calls[0][0].to).toEqual({ name: "", address: email });
  });
});

describe("a registration that is refused, as before", () => {
  const taken = { name: "Bob", email: "bob@example.com", password: "x", bank: "กรุงไทย", bankAccountNumber: "9999999999", promptPayPhone: "0899999999" };
  it.each([
    ["the email", { email: "BOB@example.com" }, "อีเมลนี้ถูกใช้งานแล้ว"],
    ["the username", { username: "Bob" }, "ชื่อผู้ใช้นี้ถูกใช้งานแล้ว"],
    ["the account number", { bankAccountNumber: "9999999999" }, "เลขบัญชีธนาคารนี้ถูกใช้งานแล้ว"],
    ["the PromptPay number", { promptPayPhone: "0899999999" }, "PromptPay เบอร์นี้ถูกใช้งานแล้ว"],
  ])("%s is taken: 400 with its text, nothing stored, no mail", async (_name, more, error) => {
    await User.collection.insertOne({ ...taken } as never);
    const before = await withoutLimits();
    expect(await register(more)).toEqual({ status: 400, body: { error } });
    expect(await withoutLimits()).toEqual(before);
    expect(afterTasks).toHaveLength(0);
  });
});
