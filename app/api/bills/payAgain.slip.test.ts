import { Writable } from "node:stream";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Seam 1 of spec #13 (ticket #38): the slip check when a share changed after a
// payment. The session, the notices, SlipOK and Cloudinary are stood in for;
// the routes, mongoose and the database are real.
const { getServerSession, upload } = vi.hoisted(() => ({ getServerSession: vi.fn(), upload: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillUpdated: vi.fn(async () => undefined),
  notifyBillClosed: vi.fn(async () => undefined),
  notifyBillStatusChanged: vi.fn(async () => undefined),
  notifyGuestPaidToOwner: vi.fn(async () => undefined),
}));
vi.mock("@/lib/cloudinary", () => ({ cloudinary: { uploader: { upload_stream: upload } } }));

import Bill from "@/models/bill";
import SlipReference from "@/models/slipReference";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import * as t from "@/test/payAgain";
import { notifyBillClosed } from "@/lib/notify";
import { POST as slipCheck } from "@/app/api/bills/[billId]/slip-check/route";
import { PATCH as editBill } from "@/app/api/bills/[billId]/route";
import { PATCH as markPayment } from "@/app/api/bills/[billId]/participants/route";
import { PUT as adminEdit } from "@/app/api/admin/bills/[billId]/route";

// The texts the pay page shows, as they were before this ticket.
const USED = "สลิปนี้ถูกใช้ไปแล้ว ใช้สลิปซ้ำไม่ได้";
const ALREADY_PAID = "รายการนี้จ่ายแล้ว";
const CHANGED_MEANWHILE = "บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาส่งสลิปอีกครั้ง";
const countedAndDue = (counted: string, due: string) =>
  `รับสลิปแล้ว นับให้ ${counted} บาท แต่เจ้าของบิลเพิ่งแก้ยอดของคุณ จึงยังค้างอีก ${due} บาท กรุณาโอนส่วนที่ค้างแล้วแนบสลิปใหม่`;
const tooShort = (due: string) => `สลิปไม่ผ่านการตรวจ: ยอดในสลิปน้อยกว่ายอดที่ต้องจ่าย (${due} บาท)`;

type Who = "ann" | "guest";
type Slip = { ref: string; amount: number; receiver?: string };

/** Runs while SlipOK is answering, so after the route has read the bill. */
let whileChecking: (() => Promise<unknown>) | null = null;
let answer: Slip;

beforeAll(async () => {
  await startTestMongo();
  await SlipReference.init();
}, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await clearTestMongo();
  await t.seedPeople();
  whileChecking = null;
  vi.stubEnv("SLIPOK_BRANCH_ID", "branch");
  vi.stubEnv("SLIPOK_API_KEY", "key");
  vi.stubGlobal("fetch", async (url: string) => {
    if (!String(url).startsWith("https://api.slipok.com/")) throw new Error(`unexpected network call to ${url}`);
    const { ref, amount, receiver = "081-xxx-5678" } = answer;
    const during = whileChecking;
    whileChecking = null;
    await during?.();
    return Response.json({
      success: true,
      data: { success: true, message: "ok", transRef: ref, transTimestamp: new Date().toISOString(), amount, receiver: { displayName: "Olive", proxy: { value: receiver } } },
    });
  });
  upload.mockImplementation((opts: { public_id: string }, done: (e: undefined, r: object) => void) =>
    new Writable({
      write: (_chunk, _enc, next) => next(),
      final: (next) => {
        done(undefined, { secure_url: `https://res.cloudinary.com/demo/${opts.public_id}.jpg`, public_id: opts.public_id });
        next();
      },
    }));
});

async function send(who: Who, slip: Slip, form: Record<string, string> = {}) {
  answer = slip;
  // The guest path never reads a session.
  if (who === "ann") getServerSession.mockResolvedValueOnce(t.sessionOf(t.ann));
  const res = await slipCheck(t.slipRequest(who === "guest" ? { guestAccessToken: t.GUEST_TOKEN, ...form } : form), t.params);
  // `counted` is there only when the money was counted and a part is still due.
  const { message, counted } = (await res.json()) as { message: string; counted?: boolean };
  return { status: res.status, message, ...(counted === undefined ? {} : { counted }) };
}

const ownerEdit = async (body: object) => {
  getServerSession.mockResolvedValueOnce(t.sessionOf(t.olive));
  return editBill(t.jsonRequest("PATCH", body), t.params);
};
const raiseAnn = (amount: number) => ownerEdit({ totalPrice: 200 + amount, participants: t.shares({ olive: 100, ann: amount, bob: 100 }) });
const mark = async (paymentStatus: "paid" | "unpaid") => {
  getServerSession.mockResolvedValueOnce(t.sessionOf(t.olive));
  return markPayment(t.jsonRequest("PATCH", { userId: String(t.ann), paymentStatus }), t.params);
};
const adminPut = async (body: object) => {
  getServerSession.mockResolvedValueOnce(t.sessionOf(t.boss));
  return adminEdit(t.jsonRequest("PUT", body), t.params);
};

/** Refused with nothing written: the stored bill is the same, field by field. */
async function expectRefused(send: () => Promise<{ status: number; message: string }>, want: { status: number; message: string }) {
  const before = await t.storedBill();
  expect(await send()).toEqual(want);
  expect(await t.storedBill()).toEqual(before);
}

const raised = (over: Partial<t.Row> = {}) => ({ amount: 150, paidAmount: 100, slipInfo: t.slipOf("A"), ...over });
const recordSlip = (reference: string, who: Who = "ann") =>
  SlipReference.create({ reference, billId: t.billId, participantKey: who === "ann" ? `user:${t.ann}` : `guest:${t.guest}` });
const refs = async () => (await SlipReference.find().lean()).map((r) => r.reference).sort();

describe.each<[Who]>([["ann"], ["guest"]])("a share of 150 with 100 counted (%s)", (who) => {
  beforeEach(async () => {
    await t.storeBill([t.row.olive(), t.row[who](raised()), t.row.bob(t.paid({ paidAmount: 100 }))]);
    await recordSlip("A", who);
  });

  it("is paid by a slip of 50: 150 counted, and the bill closes", async () => {
    expect((await send(who, { ref: "B", amount: 50 })).status).toBe(200);
    expect(await t.money(who)).toEqual({ amount: 150, paymentStatus: "paid", paidAmount: 150 });
    const bill = await t.storedBill();
    expect(bill!.billStatus).toBe("paid");
    expect((await t.storedRow(who)).paidAt).toBeInstanceOf(Date);
    expect((await t.storedRow(who)).slipInfo).toMatchObject({ reference: "B", verified: true });
    expect(await refs()).toEqual(["A", "B"]);
    expect(notifyBillClosed).toHaveBeenCalledTimes(1);
  });

  it("refuses a slip of 49.99, naming 50.00, and writes nothing", () =>
    expectRefused(() => send(who, { ref: "B", amount: 49.99 }), { status: 422, message: tooShort("50.00") }));

  it("refuses the slip that paid the first 100, and writes nothing", async () => {
    await expectRefused(() => send(who, { ref: "A", amount: 100 }), { status: 409, message: USED });
    expect(await refs()).toEqual(["A"]);
  });
});

describe("a slip that already counted never pays twice (Q6)", () => {
  it("after two raises: neither the first nor the second slip pays the third difference", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    expect((await send("ann", { ref: "A", amount: 100 })).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    expect((await raiseAnn(150)).status).toBe(200);
    expect((await send("ann", { ref: "B", amount: 50 })).status).toBe(200);
    expect((await raiseAnn(180)).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 180, paymentStatus: "unpaid", paidAmount: 150 });

    await expectRefused(() => send("ann", { ref: "A", amount: 100 }), { status: 409, message: USED });
    await expectRefused(() => send("ann", { ref: "B", amount: 50 }), { status: 409, message: USED });
    expect((await send("ann", { ref: "C", amount: 30 })).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 180, paymentStatus: "paid", paidAmount: 180 });
  });

  it("when the first slip is known only from slipInfo.reference (a row from before the collection)", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(raised()), t.row.bob()]);
    await expectRefused(() => send("ann", { ref: "A", amount: 100 }), { status: 409, message: USED });
  });

  it("when that row's old slip was then replaced by the slip for the difference", async () => {
    // Paid before this change: no paidAmount, and no SlipReference row.
    await t.storeBill([t.row.olive(), t.row.ann(t.paid({ slipInfo: t.slipOf("A") })), t.row.bob()]);
    await raiseAnn(150);
    expect((await send("ann", { ref: "B", amount: 50 })).status).toBe(200);
    await raiseAnn(200);
    await expectRefused(() => send("ann", { ref: "A", amount: 100 }), { status: 409, message: USED });
  });

  it("when a refused slip was sent in between: the evidence of the first payment stays", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(t.paid({ slipInfo: t.slipOf("A") })), t.row.bob()]);
    await raiseAnn(150);
    await expectRefused(() => send("ann", { ref: "X", amount: 20 }), { status: 422, message: tooShort("50.00") });
    await expectRefused(() => send("ann", { ref: "A", amount: 100 }), { status: 409, message: USED });
  });

  it("when an old slip is replaced after the owner reset the person to unpaid", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ paidAmount: 0, slipInfo: t.slipOf("A") }), t.row.bob()]);
    expect((await send("ann", { ref: "B", amount: 100 })).status).toBe(200);
    await raiseAnn(150);
    await expectRefused(() => send("ann", { ref: "A", amount: 100 }), { status: 409, message: USED });
  });

  it("when the same new slip is sent twice at once for the difference", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(raised()), t.row.bob()]);
    getServerSession.mockResolvedValue(t.sessionOf(t.ann));
    answer = { ref: "B", amount: 50 };
    const both = await Promise.all([1, 2].map(() => slipCheck(t.slipRequest(), t.params)));
    getServerSession.mockReset();
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "paid", paidAmount: 150 });
    expect(await refs()).toEqual(["A", "B"]);
  });

  it("when that slip was refused first and the person was then marked paid by hand", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    expect((await send("ann", { ref: "X", amount: 99.99 })).status).toBe(422);
    await mark("paid");
    await raiseAnn(150);
    expect((await send("ann", { ref: "B", amount: 50 })).status).toBe(200);
    await raiseAnn(240);
    await expectRefused(() => send("ann", { ref: "X", amount: 99.99 }), { status: 409, message: USED });
  });

  /** Ann's share on a second bill of Olive's, paid with the same transfer. */
  async function payAnotherBill(reference: string) {
    const other = new mongoose.Types.ObjectId();
    await t.storeBill([t.row.olive(), t.row.ann()], { _id: other });
    getServerSession.mockResolvedValueOnce(t.sessionOf(t.ann));
    answer = { ref: reference, amount: 100 };
    return (await slipCheck(t.slipRequest(), { params: Promise.resolve({ billId: String(other) }) })).status;
  }

  it("a slip for another bill, refused here, is not used up by a hand payment", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    expect((await send("ann", { ref: "X", amount: 100, receiver: "099-xxx-0000" })).status).toBe(422);
    await mark("paid");
    await raiseAnn(150);
    expect((await send("ann", { ref: "B", amount: 50 })).status).toBe(200);
    expect(await payAnotherBill("X")).toBe(200);
  });

  it("a refused slip on a row with nothing ever counted stays free", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    expect((await send("ann", { ref: "X", amount: 60 })).status).toBe(422);
    expect((await send("ann", { ref: "B", amount: 100 })).status).toBe(200);
    expect(await refs()).toEqual(["B"]);
    expect(await payAnotherBill("X")).toBe(200);
  });

  it("for another person on the bill either", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(raised()), t.row.bob(t.paid({ paidAmount: 100, slipInfo: t.slipOf("Z") }))]);
    await SlipReference.create({ reference: "Z", billId: t.billId, participantKey: `user:${t.bob}` });
    await expectRefused(() => send("ann", { ref: "Z", amount: 100 }), { status: 409, message: USED });
  });
});

describe("a person with nothing counted keeps today's behaviour", () => {
  it("a double tap of the first payment counts it once", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    getServerSession.mockResolvedValue(t.sessionOf(t.ann));
    answer = { ref: "A", amount: 100 };
    const both = await Promise.all([1, 2].map(() => slipCheck(t.slipRequest(), t.params)));
    getServerSession.mockReset();
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    expect(await refs()).toEqual(["A"]);
    await expectRefused(() => send("ann", { ref: "A", amount: 100 }), { status: 409, message: ALREADY_PAID });
  });

  it("the same slip may be sent again after the owner marked them unpaid", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ slipInfo: t.slipOf("A") }), t.row.bob()]);
    await recordSlip("A");
    expect((await send("ann", { ref: "A", amount: 100 })).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
  });

  it("a refused first slip is still kept for the owner to look at", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    expect(await send("ann", { ref: "X", amount: 60 })).toEqual({ status: 422, message: tooShort("100.00") });
    expect((await t.storedRow("ann")).slipInfo).toMatchObject({ reference: "X", verified: false });
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: undefined });
    expect(await refs()).toEqual([]);
  });

  it("a slip of more than the share counts the share only", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    await send("ann", { ref: "A", amount: 120 });
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
  });

  it("an unpaid row from before this change owes its whole share", async () => {
    await t.storeBill([t.row.olive(), t.row.ann({ amount: 33.33 }), t.row.bob()]);
    expect(await send("ann", { ref: "A", amount: 33.32 })).toEqual({ status: 422, message: tooShort("33.33") });
    expect((await send("ann", { ref: "B", amount: 33.33 })).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 33.33, paymentStatus: "paid", paidAmount: 33.33 });
  });
});

describe("the bill changes while the slip is being checked (Q8c)", () => {
  const sendA = () => send("ann", { ref: "A", amount: 100 });
  const adminRaise = () =>
    adminPut({ totalPrice: 350, participants: [{ _id: String(t.rowIds.ann), amount: 150, paymentStatus: "unpaid" }] });

  // A stored bill with and without Mongoose's version: rows written straight to the database have none.
  describe.each([["with a version", {}], ["without a version", { __v: undefined }]])("(%s)", (_name, over) => {
    beforeEach(() => t.storeBill([t.row.olive(), t.row.ann(), t.row.bob(t.paid({ paidAmount: 100 }))], over));

    it.each([
      ["the owner", () => raiseAnn(150)],
      ["an admin", adminRaise],
    ])("%s raises the share: the slip counts 100, the person owes 50, the new share stays", async (_who, raise) => {
      let status = 0;
      whileChecking = async () => { status = (await raise()).status; };
      const res = await sendA();
      expect(status).toBe(200);
      expect(res).toEqual({ status: 409, message: countedAndDue("100.00", "50.00"), counted: true });
      expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
      expect((await t.storedRow("ann")).paidAt).toBeUndefined();
      const bill = await t.storedBill();
      expect(bill).toMatchObject({ billStatus: "pending", totalPrice: 350 });
      expect(await refs()).toEqual(["A"]);
      expect(notifyBillClosed).not.toHaveBeenCalled();
      await expectRefused(sendA, { status: 409, message: USED });
      expect((await send("ann", { ref: "B", amount: 50 })).status).toBe(200);
      expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "paid", paidAmount: 150 });
    });

    it("the owner lowers the share: paid, with what was sent still counted", async () => {
      whileChecking = () => raiseAnn(70);
      expect((await sendA()).status).toBe(200);
      expect(await t.money("ann")).toEqual({ amount: 70, paymentStatus: "paid", paidAmount: 100 });
      expect((await t.storedBill())!.billStatus).toBe("paid");
    });

    it("the owner marks the person paid by hand: counted once", async () => {
      whileChecking = () => mark("paid");
      expect(await sendA()).toEqual({ status: 409, message: ALREADY_PAID });
      expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
      // The transfer was real: it stays used, so it cannot also pay a later difference.
      expect(await refs()).toEqual(["A"]);
      await raiseAnn(150);
      await expectRefused(sendA, { status: 409, message: USED });
      expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
      // Set back by hand, nothing is counted, and the same slip may be sent again.
      await raiseAnn(100);
      await mark("unpaid");
      expect((await sendA()).status).toBe(200);
      expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    });

    it("the owner marks the person paid and raises the share: the slip stays used, and is not asked for again", async () => {
      whileChecking = async () => { await mark("paid"); await raiseAnn(150); };
      expect(await sendA()).toEqual({ status: 409, message: countedAndDue("100.00", "50.00"), counted: true });
      expect(await refs()).toEqual(["A"]);
      await expectRefused(sendA, { status: 409, message: USED });
      expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
    });

    it("a refused slip lands, then the owner marks the person paid and raises: the slip still stays used", async () => {
      whileChecking = async () => {
        await send("ann", { ref: "X", amount: 60 });
        await mark("paid");
        await raiseAnn(150);
      };
      expect(await sendA()).toEqual({ status: 409, message: countedAndDue("100.00", "50.00"), counted: true });
      await expectRefused(sendA, { status: 409, message: USED });
      expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
    });

    it("a slip one satang short, marked paid and raised meanwhile: it is not asked for again and pays nothing more", async () => {
      whileChecking = async () => { await mark("paid"); await raiseAnn(150); };
      const sendShort = () => send("ann", { ref: "S", amount: 99.99 });
      expect(await sendShort()).toEqual({ status: 409, message: countedAndDue("100.00", "50.00"), counted: true });
      await expectRefused(sendShort, { status: 409, message: USED });
      expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
    });

    it("the owner takes the person off the bill: nothing is written and the transfer is free again", async () => {
      whileChecking = () => ownerEdit({ totalPrice: 200, participants: t.shares({ olive: 100, bob: 100 }) });
      expect((await sendA()).status).toBe(404);
      expect((await t.storedBill())!.participants).toHaveLength(2);
      expect(await refs()).toEqual([]);
    });

    it("the owner deletes the bill: the transfer is free again", async () => {
      whileChecking = () => Bill.collection.deleteOne({ _id: t.billId });
      expect(await sendA()).toEqual({ status: 404, message: "ไม่พบบิลนี้" });
      expect(await refs()).toEqual([]);
    });

    it("another person's row changes: both payments are kept", async () => {
      whileChecking = async () => {
        getServerSession.mockResolvedValueOnce(t.sessionOf(t.olive));
        await markPayment(t.jsonRequest("PATCH", { userId: String(t.bob), paymentStatus: "unpaid" }), t.params);
      };
      expect((await sendA()).status).toBe(200);
      expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
      expect(await t.money("bob")).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: 0 });
      expect((await t.storedBill())!.billStatus).toBe("pending");
    });
  });

  it("a refused slip does not undo a hand payment made meanwhile", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    whileChecking = () => mark("paid");
    expect(await send("ann", { ref: "X", amount: 60 })).toEqual({ status: 409, message: ALREADY_PAID });
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    expect((await t.storedRow("ann")).slipInfo).toBeUndefined();
  });

  it("the owner resets a partly paid person: the slip is not added to a count that is gone", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(raised()), t.row.bob()]);
    whileChecking = () => mark("unpaid");
    expect(await send("ann", { ref: "B", amount: 50 })).toEqual({ status: 409, message: CHANGED_MEANWHILE });
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 0 });
    expect(await refs()).toEqual([]);
  });

  it("the write itself is conditional: a share raised between the last read and the write is not overwritten", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    const real = Bill.updateOne.bind(Bill);
    // Straight to the database and without moving the version: the row's own amount must be in the condition.
    vi.spyOn(Bill, "updateOne").mockImplementationOnce(((...args: Parameters<typeof real>) =>
      (async () => {
        await Bill.collection.updateOne({ _id: t.billId, "participants._id": t.rowIds.ann }, { $set: { "participants.$.amount": 150 } });
        return real(...args);
      })()) as never);
    expect((await sendA()).status).toBe(409);
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
  });

  it("the write is conditional on the whole bill: another row that changed meanwhile keeps the bill's status right", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob(t.paid({ paidAmount: 100 }))]);
    const real = Bill.updateOne.bind(Bill);
    vi.spyOn(Bill, "updateOne").mockImplementationOnce(((...args: Parameters<typeof real>) =>
      (async () => {
        getServerSession.mockResolvedValueOnce(t.sessionOf(t.olive));
        await markPayment(t.jsonRequest("PATCH", { userId: String(t.bob), paymentStatus: "unpaid" }), t.params);
        return real(...args);
      })()) as never);
    expect((await sendA()).status).toBe(200);
    expect(await t.money("bob")).toEqual({ amount: 100, paymentStatus: "unpaid", paidAmount: 0 });
    expect((await t.storedBill())!.billStatus).toBe("pending");
  });

  it("the same slip sent twice, counted by the second request: the first does not free the transfer", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    const real = Bill.findById.bind(Bill);
    let reads = 0;
    vi.spyOn(Bill, "findById").mockImplementation(((...args: Parameters<typeof real>) => {
      reads += 1;
      // The second read is the first request's own read before it writes; by then it holds the transfer.
      if (reads !== 2) return real(...args);
      return { lean: async () => {
        expect((await sendA()).status).toBe(200);
        return real(...args).lean();
      } };
    }) as never);
    expect(await sendA()).toEqual({ status: 409, message: ALREADY_PAID });
    expect(await refs()).toEqual(["A"]);
    expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
  });

  it("another transfer counted meanwhile: this one stays free, and pays the next difference", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    whileChecking = async () => { expect((await send("ann", { ref: "C", amount: 100 })).status).toBe(200); };
    expect((await sendA()).status).toBe(409);
    expect(await refs()).toEqual(["C"]);
    await raiseAnn(200);
    expect((await sendA()).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 200, paymentStatus: "paid", paidAmount: 200 });
  });

  it("a guest's slip survives an admin raising the share the same way", async () => {
    await t.storeBill([t.row.olive(), t.row.guest()]);
    whileChecking = () => adminPut({ totalPrice: 250, participants: [{ _id: String(t.rowIds.guest), amount: 150 }] });
    expect((await send("guest", { ref: "A", amount: 100 })).status).toBe(409);
    expect(await t.money("guest")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
  });
});

describe("the edit was read before the slip was written, and saved after it (the reverse race)", () => {
  /** The next read of the bill returns what is stored now, after Ann's slip has been counted behind it. */
  function slipLandsAfterTheRead() {
    const real = Bill.findById.bind(Bill);
    let slipStatus = 0;
    vi.spyOn(Bill, "findById").mockImplementationOnce(((...args: Parameters<typeof real>) =>
      (async () => {
        const doc = await real(...args);
        slipStatus = (await send("ann", { ref: "A", amount: 100 })).status;
        return doc;
      })()) as never);
    return () => slipStatus;
  }

  describe.each([["with a version", {}], ["without a version", { __v: undefined }]])("(%s)", (_name, over) => {
    beforeEach(() => t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()], over));

    it("the owner's raise keeps the payment: 100 counted, 50 owed", async () => {
      const slip = slipLandsAfterTheRead();
      expect((await raiseAnn(150)).status).toBe(200);
      expect(slip()).toBe(200);
      expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "unpaid", paidAmount: 100 });
      expect((await t.storedRow("ann")).slipInfo).toMatchObject({ reference: "A" });
    });

    it("an admin's raise made meanwhile is not undone by the owner's save", async () => {
      const real = Bill.findById.bind(Bill);
      vi.spyOn(Bill, "findById").mockImplementationOnce(((...args: Parameters<typeof real>) =>
        (async () => {
          const doc = await real(...args);
          await adminPut({ totalPrice: 350, participants: [{ _id: String(t.rowIds.ann), amount: 150 }] });
          return doc;
        })()) as never);
      const res = await ownerEdit({ title: "Late dinner", totalPrice: 300, participants: t.shares({ olive: 100, ann: 100, bob: 100 }) });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe("บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาลองอีกครั้ง");
      expect(await t.money("ann")).toMatchObject({ amount: 150 });
      expect(await t.storedBill()).toMatchObject({ title: "Dinner", totalPrice: 350 });
    });

    /** The owner's save reads the bill, `other` is saved, then the owner's save goes on. */
    function savedAfterTheRead(other: () => Promise<unknown>) {
      const real = Bill.findById.bind(Bill);
      vi.spyOn(Bill, "findById").mockImplementationOnce(((...args: Parameters<typeof real>) =>
        (async () => {
          const doc = await real(...args);
          await other();
          return doc;
        })()) as never);
    }
    const unchanged = { title: "Late dinner", totalPrice: 300, participants: t.shares({ olive: 100, ann: 100, bob: 100 }) };

    it.each([
      ["title", { title: "Supper" }, { title: "Supper" }],
      ["note", { description: "cash" }, { description: "cash" }],
      ["items", { items: [{ items: "Sushi", price: 300 }] }, { items: [{ items: "Sushi" }] }],
      ["name of a person", { participants: [{ _id: String(t.rowIds.ann), name: "Annie" }] }, { participants: [{}, { name: "Annie" }, {}] }],
    ])("an admin's new %s is not overwritten by the owner's save", async (_what, change, stays) => {
      savedAfterTheRead(() => adminPut(change));
      expect((await ownerEdit(unchanged)).status).toBe(409);
      expect(await t.storedBill()).toMatchObject(stays);
    });

    it("the same save sent twice at once is answered 200 both times", async () => {
      let inner = 0;
      savedAfterTheRead(async () => { inner = (await raiseAnn(150)).status; });
      const res = await raiseAnn(150);
      expect([inner, res.status]).toEqual([200, 200]);
      expect(await t.money("ann")).toMatchObject({ amount: 150 });
    });

    it("the owner cannot take off a person whose slip was counted meanwhile", async () => {
      slipLandsAfterTheRead();
      expect((await ownerEdit({ totalPrice: 200, participants: t.shares({ olive: 100, bob: 100 }) })).status).toBe(409);
      expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    });

    it("the admin's raise is refused and the payment stays", async () => {
      slipLandsAfterTheRead();
      const res = await adminPut({ totalPrice: 350, participants: [{ _id: String(t.rowIds.ann), amount: 150, paymentStatus: "unpaid" }] });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe("บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาลองอีกครั้ง");
      expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    });

    it("an admin changing only the total does not save over it either", async () => {
      slipLandsAfterTheRead();
      expect((await adminPut({ title: "Late dinner" })).status).toBe(409);
      expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
      expect((await t.storedBill())!.billStatus).toBe("pending");
    });

    it.each(["paid", "unpaid"] as const)("the owner's hand mark %s is refused and the payment stays", async (status) => {
      slipLandsAfterTheRead();
      const res = await mark(status);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe("บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาลองอีกครั้ง");
      expect(await t.money("ann")).toEqual({ amount: 100, paymentStatus: "paid", paidAmount: 100 });
    });
  });
});

describe("a slip that was claimed but not counted", () => {
  const failTheBillWrite = () =>
    vi.spyOn(Bill, "updateOne").mockImplementationOnce((() => Promise.reject(new Error("write failed"))) as never);
  const down = (() => Promise.reject(new Error("release failed"))) as never;

  beforeEach(async () => {
    await t.storeBill([t.row.olive(), t.row.ann(), t.row.bob()]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("is released on a second try when the first release fails", async () => {
    failTheBillWrite();
    vi.spyOn(SlipReference, "deleteOne").mockImplementationOnce(down);
    expect((await send("ann", { ref: "A", amount: 100 })).status).toBe(500);
    expect(await refs()).toEqual([]);
  });

  it("is logged with its reference and bill when both tries fail", async () => {
    failTheBillWrite();
    vi.spyOn(SlipReference, "deleteOne").mockImplementationOnce(down).mockImplementationOnce(down);
    expect((await send("ann", { ref: "A", amount: 100 })).status).toBe(500);
    expect(console.error).toHaveBeenCalledWith("Slip reference not released:", { reference: "A", billId: String(t.billId) });
  });

  it("with autoPaid false on a row with money counted, can be sent again and then counts", async () => {
    await t.db().collection("bills").deleteMany({});
    await t.storeBill([t.row.olive(), t.row.ann(raised()), t.row.bob()]);
    await recordSlip("A");
    expect((await send("ann", { ref: "B", amount: 50 }, { autoPaid: "false" })).status).toBe(200);
    expect(await refs()).toEqual(["A"]);
    expect((await t.storedRow("ann")).slipInfo).toMatchObject({ reference: "A" });
    expect((await send("ann", { ref: "B", amount: 50 })).status).toBe(200);
    expect(await t.money("ann")).toEqual({ amount: 150, paymentStatus: "paid", paidAmount: 150 });
  });
});

describe("a short slip names the due as it is after the check (Q8a)", () => {
  it.each([
    ["nothing counted, the slip is stored", {}, 60, "150.00"],
    ["money counted, the slip is not stored", raised({ amount: 120 }), 10, "50.00"],
  ])("%s", async (_name, ann, amount, due) => {
    await t.storeBill([t.row.olive(), t.row.ann(ann), t.row.bob()]);
    whileChecking = () => raiseAnn(150);
    expect(await send("ann", { ref: "X", amount })).toEqual({ status: 422, message: tooShort(due) });
  });
});

describe("a slip that was short when the check began, but not after it", () => {
  it.each([
    ["nothing is due any more", raised(), 100, ALREADY_PAID],
    ["it covers the share lowered meanwhile", {}, 60, CHANGED_MEANWHILE],
  ])("%s", async (_name, ann, share, message) => {
    await t.storeBill([t.row.olive(), t.row.ann(ann), t.row.bob()]);
    whileChecking = () => raiseAnn(share === 100 ? 100 : 60);
    expect(await send("ann", { ref: "X", amount: share === 100 ? 20 : 60 })).toEqual({ status: 409, message });
  });
});

describe("the audit row of a slip check (Q13)", () => {
  it("names the due it was checked against, what is counted now and what is still due", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(raised()), t.row.bob()]);
    await send("ann", { ref: "B", amount: 50 });
    const verified = await t.db().collection("auditlogs").findOne({ action: "SLIP_VERIFIED" });
    expect(verified!.meta).toMatchObject({ expected: 50, slipAmount: 50, paidAmount: 150, due: 0 });
  });

  it("names them on a refused slip too", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(raised()), t.row.bob()]);
    await send("ann", { ref: "B", amount: 20 });
    const rejected = await t.db().collection("auditlogs").findOne({ action: "SLIP_REJECTED" });
    expect(rejected!.meta).toMatchObject({ expected: 50, slipAmount: 20, paidAmount: 100, due: 50 });
  });
});
