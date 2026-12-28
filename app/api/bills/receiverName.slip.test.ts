import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// #4: the receiver's name on a slip against the owner's account name. The
// session, the notices, SlipOK and Cloudinary are stood in for; the routes,
// mongoose and the database are real.
const { getServerSession, upload } = vi.hoisted(() => ({ getServerSession: vi.fn(), upload: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillUpdated: vi.fn(async () => undefined),
  notifyBillClosed: vi.fn(async () => undefined),
  notifyBillStatusChanged: vi.fn(async () => undefined),
  notifyGuestPaidToOwner: vi.fn(async () => undefined),
}));
vi.mock("@/lib/cloudinary", () => ({ cloudinary: { uploader: { upload_stream: upload } } }));

import SlipReference from "@/models/slipReference";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import * as t from "@/test/payAgain";
import { POST as slipCheck } from "@/app/api/bills/[billId]/slip-check/route";
import { PATCH as markPayment } from "@/app/api/bills/[billId]/participants/route";
import { GET as readBill, PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { GET as readProfile, PATCH as saveProfile } from "@/app/api/account/profile/route";

const OTHER_NAME = "สลิปไม่ผ่านการตรวจ: ชื่อบัญชีผู้รับในสลิปไม่ตรงกับชื่อบัญชีของเจ้าของบิล";
const OTHER_ACCOUNT = "สลิปไม่ผ่านการตรวจ: บัญชีผู้รับในสลิปไม่ตรงกับเจ้าของบิล";
let receiver: object;
let reference = "A";
let amount = 100;

beforeAll(async () => {
  await startTestMongo();
  await SlipReference.init();
}, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  vi.clearAllMocks();
  reference = "A";
  amount = 100;
  await clearTestMongo();
  await t.seedPeople();
  await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
  vi.stubEnv("SLIPOK_BRANCH_ID", "branch");
  vi.stubEnv("SLIPOK_API_KEY", "key");
  vi.stubGlobal("fetch", async (url: string) => {
    if (!String(url).startsWith("https://api.slipok.com/")) throw new Error(`unexpected network call to ${url}`);
    return Response.json({ success: true, data: { success: true, message: "ok", transRef: reference, transTimestamp: new Date().toISOString(), amount, receiver } });
  });
  upload.mockImplementation((opts: { public_id: string }, done: (e: undefined, r: object) => void) =>
    new Writable({
      write: (_chunk, _enc, next) => next(),
      final: (next) => {
        done(undefined, { secure_url: "https://res.cloudinary.com/demo/a.jpg", public_id: opts.public_id });
        next();
      },
    }));
});

const EMAILS = new Map([[t.olive, "olive@example.com"], [t.ann, "ann@example.com"]]);
/** The profile route finds the person by the session's address. */
const as = (who: typeof t.ann) =>
  getServerSession.mockResolvedValueOnce({ user: { ...t.sessionOf(who).user, email: EMAILS.get(who) } });
/** The shape of SlipOK's documented answer, on Olive's PromptPay number. */
const named = (displayName: string, name: string, proxy = "081-xxx-5678") => ({
  displayName, name, proxy: { type: "MSISDN", value: proxy }, account: { type: "BANKAC", value: "xxx-x-x3109-x" },
});
async function pay(slipReceiver: object) {
  receiver = slipReceiver;
  as(t.ann);
  const res = await slipCheck(t.slipRequest({}), t.params);
  return { status: res.status, message: ((await res.json()) as { message: string }).message };
}
async function saveName(bankAccountName: string) {
  as(t.olive);
  const res = await saveProfile(t.jsonRequest("PATCH", { bankAccountName }));
  expect(res.status).toBe(200);
}

describe("a slip to the owner's number", () => {
  it("is refused when it names somebody else, and counts nothing", async () => {
    await saveName("สมชาย ใจดี");
    expect(await pay(named("นาย วิชัย ก", "MR. WICHAI K"))).toEqual({ status: 422, message: OTHER_NAME });
    const row = await t.storedRow("ann");
    expect(row).toMatchObject({ paymentStatus: "unpaid", slipInfo: { verified: false, reference: "A" } });
    expect(row.paidAmount ?? 0).toBe(0);
    expect(await SlipReference.countDocuments()).toBe(0);
    const audit = await t.db().collection("auditlogs").findOne({ action: "SLIP_REJECTED" });
    expect(audit!.meta).toMatchObject({ receiverMatched: false, nameDiffers: true });
  });

  it.each([
    ["the owner's name in Thai", "สมชาย ใจดี"],
    ["the owner's name in English", "Somchai Jaidee"],
  ])("is counted when it holds %s", async (_case, name) => {
    await saveName(name);
    expect((await pay(named("นาย สมชาย ใ", "MR. SOMCHAI J"))).status).toBe(200);
    expect((await t.storedRow("ann")).paymentStatus).toBe("paid");
  });

  it("is counted as before when the owner gave no account name, whatever the profile name is", async () => {
    expect((await pay(named("นาย วิชัย ก", "MR. WICHAI K"))).status).toBe(200);
  });
});

it("the right name does not make up for another account", async () => {
  await saveName("สมชาย ใจดี");
  expect(await pay(named("นาย สมชาย ใ", "MR. SOMCHAI J", "089-xxx-0000"))).toEqual({ status: 422, message: OTHER_ACCOUNT });
});

it("a slip refused by its name and then counted by hand never pays a later raise", async () => {
  const right = named("นาย สมชาย ใ", "MR. SOMCHAI J");
  const raise = (share: number) => {
    as(t.olive);
    return editBill(t.jsonRequest("PATCH", { totalPrice: 200 + share, participants: t.shares({ olive: 100, ann: share, bob: 100 }) }), t.params);
  };
  await saveName("วิชัย ใจดี");
  expect((await pay(right)).message).toBe(OTHER_NAME);
  as(t.olive);
  expect((await markPayment(t.jsonRequest("PATCH", { userId: String(t.ann), paymentStatus: "paid" }), t.params)).status).toBe(200);
  await saveName("สมชาย ใจดี");

  expect((await raise(150)).status).toBe(200);
  [reference, amount] = ["B", 50];
  expect((await pay(right)).status).toBe(200);

  expect((await raise(200)).status).toBe(200);
  [reference, amount] = ["A", 100];
  expect(await pay(right)).toEqual({ status: 409, message: "สลิปนี้ถูกใช้ไปแล้ว ใช้สลิปซ้ำไม่ได้" });
  expect((await t.storedRow("ann")).paidAmount).toBe(150);
});

describe("the account name in the profile", () => {
  const read = async () => {
    as(t.olive);
    return ((await (await readProfile()).json()) as { profile: { bankAccountName?: string } }).profile.bankAccountName;
  };

  it("is saved, read back and taken away", async () => {
    await saveName("  สมชาย   ใจดี ");
    expect(await read()).toBe("สมชาย ใจดี");
    await saveName("");
    expect(await read()).toBeUndefined();
  });

  it("is not shown to a friend who opens the bill", async () => {
    await saveName("สมชาย ใจดี");
    as(t.ann);
    const res = await readBill(t.jsonRequest("GET"), t.params);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("สมชาย");
  });
});
