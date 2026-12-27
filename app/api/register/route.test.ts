import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";

// Tickets #6 and #5: register stores the form and mails a link; it creates no
// account, and answers the same for an address that has one.
// Mocks: nodemailer (nothing leaves the machine) and lib/afterResponse.ts, whose tasks
// wait in a list until the test runs them. The route, the mail templates,
// mongoose and the database are real.
const { sendMail, afterTasks } = vi.hoisted(() => ({ sendMail: vi.fn(), afterTasks: [] as Array<() => Promise<void>> }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/afterResponse", async (original) => {
  const { runLogged } = await original<typeof import("@/lib/afterResponse")>();
  return { afterResponse: (what: string, work: () => Promise<unknown>) => void afterTasks.push(() => runLogged(what, work)) };
});

import { tombstoneOf } from "@/lib/deletedUser";
import { hashToken } from "@/lib/tokens";
import EmailVerification from "@/models/emailVerification";
import RateLimit from "@/models/rateLimit";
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
  vi.useRealTimers();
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
    await runAfter();
    const [first] = await pending();
    await register({ username: "Ann 2", promptPayPhone: undefined });
    await runAfter();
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
    await Promise.all(afterTasks.splice(0).map((task) => task()));
    expect(await pending()).toHaveLength(1);
  });
});

it("a save that lost to another one at the same moment is tried again", async () => {
  vi.spyOn(EmailVerification, "replaceOne").mockImplementationOnce((async () => {
    throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
  }) as never);
  expect(await register()).toEqual(ANSWER);
  await runAfter();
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

// Ticket #5. Every case uses the same address, so whole answers can be compared.
describe("the answer and the work before it say nothing about the address", () => {
  const old = { name: "Bob", email: "ann@example.com", password: "x", bank: "กรุงไทย", bankAccountNumber: "9999999999", promptPayPhone: "0899999999" };
  const account = (more: object = {}) => async () => void (await User.collection.insertOne({ ...old, ...more } as never));
  const HAS_ACCOUNT: Array<[string, () => Promise<void>]> = [
    ["a verified account", account({ role: "user", emailVerifiedAt: new Date() })],
    ["an old account, the field missing", account({ role: "user" })],
    ["an old account, the field null", account({ role: "user", emailVerifiedAt: null })],
    ["an old account with no role", account()],
    ["a suspended account", account({ role: "user", disabledAt: new Date() })],
    ["an Admin", account({ role: "admin", emailVerifiedAt: new Date() })],
  ];
  const NO_ACCOUNT: Array<[string, () => Promise<void>]> = [
    ["a new address", async () => {}],
    ["a pending registration", async () => {
      await register({ username: "Earlier", bankAccountNumber: "7777777777" });
      await runAfter();
      sendMail.mockClear();
      await RateLimit.collection.deleteMany({});
    }],
    ["a deleted account's freed address", async () => {
      const id = new mongoose.Types.ObjectId();
      await User.collection.insertOne({ _id: id, ...tombstoneOf(id, new Date()) } as never);
    }],
  ];
  const ALL = [...NO_ACCOUNT, ...HAS_ACCOUNT];
  const LIMITS: Array<[string, () => Promise<unknown>]> = [
    ["no limit reached", async () => {}],
    ["the address's limit reached", () => counted("verification-mail:email:ann@example.com", 3)],
    ["the day's limit reached", () => counted("verification-mail:day", 300)],
  ];
  const counted = (key: string, count: number) =>
    RateLimit.collection.insertOne({ key, count, expiresAt: new Date(Date.now() + HOUR) } as never);
  const counters = async () => Object.fromEntries((await RateLimit.find().lean()).map((r) => [r.key, r.count]));
  const users = () => User.collection.find().toArray();

  /**
   * The whole answer, and the kind of every database call made before it: the
   * collection, the method and the fields asked for.
   */
  const watched = async (more: object = {}) => {
    const calls: string[] = [];
    const hash = vi.spyOn(bcrypt, "hash");
    mongoose.set("debug", (collection: string, method: string, filter: object) => void calls.push(`${collection}.${method} ${Object.keys(filter)}`));
    try {
      const res = await POST(new NextRequest("http://localhost/api/register", { method: "POST", body: JSON.stringify({ ...FORM, ...more }) }));
      return { status: res.status, headers: [...res.headers], text: await res.text(), calls: [...calls], hashes: hash.mock.calls.map(([, cost]) => cost) };
    } finally {
      mongoose.set("debug", false);
      hash.mockRestore();
    }
  };

  it.each(LIMITS)("%s: the same bytes, headers and work for every kind of address", async (_name, reach) => {
    const seen: Array<[string, Awaited<ReturnType<typeof watched>>]> = [];
    const taken = HAS_ACCOUNT.map(([name]) => name);
    for (const [name, prepare] of ALL) {
      await clearTestMongo();
      await prepare();
      await reach();
      const before = await withoutLimits();
      const answer = await watched();
      if (taken.includes(name)) expect(await withoutLimits(), name).toEqual(before);
      else expect((await pending()).map((r) => r.name), name).toEqual(["Ann"]);
      expect(afterTasks, name).toHaveLength(1);
      seen.push([name, answer]);
      await runAfter();
    }
    const [, first] = seen[0];
    expect({ status: first.status, body: JSON.parse(first.text) }).toEqual(ANSWER);
    expect(first.hashes).toEqual([12]);
    // The same list for every limit too: the budget is taken after the answer.
    expect(first.calls).toEqual([
      "ratelimits.deleteOne key,expiresAt",
      "ratelimits.findOneAndUpdate key",
      "users.findOne name",
      "users.findOne bankAccountNumber",
      "users.findOne promptPayPhone",
      "users.findOne email",
      "emailverifications.replaceOne kind,email",
    ]);
    expect(seen).toEqual(ALL.map(([name]) => [name, first]));
  });

  describe("a taken username, account number or PromptPay number", () => {
    const taken = [
      ["username", { username: "Cat" }, "ชื่อผู้ใช้นี้ถูกใช้งานแล้ว"],
      ["account number", { bankAccountNumber: "3333333333" }, "เลขบัญชีธนาคารนี้ถูกใช้งานแล้ว"],
      ["PromptPay number", { promptPayPhone: "0833333333" }, "PromptPay เบอร์นี้ถูกใช้งานแล้ว"],
    ] as const;
    it.each(taken)("%s: the same refusal for every kind of address, nothing stored or mailed", async (_field, more, error) => {
      const seen: Awaited<ReturnType<typeof watched>>[] = [];
      for (const [, prepare] of ALL) {
        await clearTestMongo();
        await prepare();
        await User.collection.insertOne({ ...old, name: "Cat", email: "cat@example.com", bankAccountNumber: "3333333333", promptPayPhone: "0833333333" } as never);
        const before = await withoutLimits();
        seen.push(await watched(more));
        await runAfter();
        expect(await withoutLimits()).toEqual(before);
        expect(sendMail).not.toHaveBeenCalled();
      }
      expect({ status: seen[0].status, body: JSON.parse(seen[0].text) }).toEqual({ status: 400, body: { error } });
      expect(seen).toEqual(ALL.map(() => seen[0]));
    });

    it.each([["username", { username: "Bob" }], ["account number", { bankAccountNumber: "9999999999" }]])(
      "%s of the very account that has the address: refused as for a new address",
      async (_field, more) => {
        await account()();
        const same = await watched(more);
        expect(await watched({ ...more, email: "new@example.com" })).toEqual(same);
        expect(same.status).toBe(400);
      },
    );
  });

  it("too many registrations from one caller: the same refusal, before the address is looked at", async () => {
    const seen: Awaited<ReturnType<typeof watched>>[] = [];
    for (const [, prepare] of ALL) {
      await clearTestMongo();
      await prepare();
      await counted("register:unknown", 20);
      seen.push(await watched());
      expect(afterTasks).toHaveLength(0);
    }
    expect(seen[0].status).toBe(429);
    expect(seen).toEqual(ALL.map(() => seen[0]));
  });

  describe("the owner of an address with an account", () => {
    it.each(HAS_ACCOUNT)("%s: is told by mail; no record, no User, and the account is as it was", async (_name, prepare) => {
      await prepare();
      const before = await users();
      expect(await register()).toEqual(ANSWER);
      await runAfter();
      expect(await pending()).toEqual([]);
      expect(await users()).toEqual(before);
      expect(Object.keys(await withoutLimits())).toEqual(["users"]);
      expect(sendMail).toHaveBeenCalledTimes(1);
      const mail = sendMail.mock.calls[0][0];
      expect(mail.to).toEqual({ name: "", address: "ann@example.com" });
      expect(mail.subject).toBe("You already have a Smart Bill account");
      for (const part of [mail.text, mail.html]) {
        expect(part).toContain("https://smartbill.example/login");
        expect(part).toContain("https://smartbill.example/forgot-password");
      }
    });

    it("the mail is the same whoever sent whatever: no token, nothing of the form, nothing of the account", async () => {
      await account()();
      await register();
      await register({ username: '<a href="https://bad.example">win</a>\r\nBcc: x@bad.example', bankAccountNumber: "4444444444", promptPayPhone: "0844444444", password: "other pass 9" });
      await runAfter();
      const [[first], [second]] = sendMail.mock.calls;
      expect(second).toEqual(first);
      const all = JSON.stringify(first);
      expect(all).not.toMatch(/token|verify-email|undefined/);
      for (const typed of ["Ann", "7890", "0812345678", PASSWORD, "กสิกร", "Bob", "9999", "bad.example"]) expect(all).not.toContain(typed);
    });

    it("gets 3 mails an hour at most, each counted once in the address's and the day's budget", async () => {
      await account()();
      expect(await Promise.all([register(), register(), register(), register()])).toEqual(Array(4).fill(ANSWER));
      await Promise.all(afterTasks.splice(0).map((task) => task()));
      expect(sendMail).toHaveBeenCalledTimes(3);
      expect(await counters()).toMatchObject({ "verification-mail:day": 3 });
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + HOUR + 1000 });
      await register();
      await runAfter();
      expect(sendMail).toHaveBeenCalledTimes(4);
      expect(await counters()).toMatchObject({ "verification-mail:email:ann@example.com": 1, "verification-mail:day": 4 });
    });

    it("shares the 3 with the mails from before the account was made", async () => {
      await register();
      await register();
      await runAfter();
      await account()();
      await register();
      await register();
      await runAfter();
      expect(sendMail.mock.calls.map(([mail]) => mail.subject)).toEqual([
        "Confirm your email for Smart Bill", "Confirm your email for Smart Bill", "You already have a Smart Bill account",
      ]);
    });

    it("the 300th mail of the day may be a notice, the 301st is not sent", async () => {
      await account()();
      await counted("verification-mail:day", 299);
      await register();
      await register();
      await runAfter();
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(await counters()).toMatchObject({ "verification-mail:email:ann@example.com": 1, "verification-mail:day": 300 });
    });

    it("a pending registration left beside the account is not touched", async () => {
      await register();
      await runAfter();
      await account()();
      const before = await pending();
      expect(await register({ username: "Ann 2" })).toEqual(ANSWER);
      await runAfter();
      expect(await pending()).toEqual(before);
      expect(sendMail.mock.calls[1][0].subject).toBe("You already have a Smart Bill account");
    });

    it("a notice that cannot be sent is logged without the address, and the answer is the same", async () => {
      await account()();
      sendMail.mockImplementation(async ({ to }) => {
        throw Object.assign(new Error(`550 ${to.address}`), { code: "EENVELOPE" });
      });
      expect(await register()).toEqual(ANSWER);
      await runAfter();
      expect(logged()).toContain("EENVELOPE");
      expect(logged()).not.toContain("ann@example.com");
    });
  });

  it.each([
    ["the write", () => vi.spyOn(EmailVerification.collection, "replaceOne")],
    ["the look at the address", () => {
      const exists = User.exists.bind(User);
      return { mockRejectedValue: (error: Error) => vi.spyOn(User, "exists").mockImplementation(((by: { email?: string }) => (by.email ? Promise.reject(error) : exists(by))) as never) };
    }],
  ])("the database fails at %s: every kind of address is told the same, and nothing is stored or mailed", async (_name, spy) => {
    const seen: Awaited<ReturnType<typeof watched>>[] = [];
    for (const [, prepare] of ALL) {
      await clearTestMongo();
      await prepare();
      const before = await withoutLimits();
      spy().mockRejectedValue(new Error("no primary"));
      seen.push(await watched());
      vi.mocked(EmailVerification.collection.replaceOne).mockRestore?.();
      vi.mocked(User.exists).mockRestore?.();
      expect(afterTasks).toHaveLength(0);
      expect(await withoutLimits()).toEqual(before);
    }
    expect({ status: seen[0].status, body: JSON.parse(seen[0].text) }).toEqual({ status: 500, body: { error: "สมัครสมาชิกไม่สำเร็จ กรุณาลองอีกครั้ง" } });
    expect(seen).toEqual(ALL.map(() => seen[0]));
  });
});
