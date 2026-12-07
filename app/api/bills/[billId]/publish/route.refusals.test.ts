import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// Only who is signed in and the notices are stood in for; the routes, mongoose
// and the database are real. Each refusal sends a body that WOULD publish if
// the guard were gone, then checks that nothing was published.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillCreatedOwner: vi.fn(async () => undefined),
}));

import Bill from "@/models/bill";
import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST as createDraft } from "@/app/api/bills/draft/route";
import { PATCH as publish } from "@/app/api/bills/[billId]/publish/route";

// The texts the screen shows (read from the routes, written by the app).
const GUEST_WAITING = "ยังมี Guest ที่ยังไม่ได้เข้าร่วม ให้ Guest เปิดลิงก์เชิญให้ครบ หรือนำช่องที่ไม่ใช้ออกก่อนเปิดบิล";
const DRAFT_GONE = "ไม่พบฉบับร่างนี้ อาจหมดอายุแล้ว กรุณาเริ่มสร้างบิลใหม่";
const ALREADY_OPEN = "บิลนี้เปิดไปแล้ว";
const CHANGED = "บิลนี้เพิ่งเปลี่ยนจากที่อื่น เช่น มีคนเข้าร่วม หรือบันทึกจากอีกหน้าต่าง กรุณากดเปิดบิลอีกครั้ง";

let ownerId: string;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  vi.restoreAllMocks();
  const owner = new mongoose.Types.ObjectId();
  await User.collection.insertOne({ _id: owner, name: "พลอย", email: "ploy@example.com", password: "x", role: "user", disabledAt: null });
  ownerId = String(owner);
  getServerSession.mockResolvedValue({ user: { id: ownerId, email: "ploy@example.com", role: "user" } });
});

const people = (guestKind: "guest_placeholder" | "guest" = "guest_placeholder") => [
  { kind: "user", userId: ownerId, name: "พลอย" },
  guestKind === "guest" ? { kind: "guest", guestId: String(new mongoose.Types.ObjectId()), name: "Somchai" } : { kind: "guest_placeholder", name: "Guest 1" },
];

const body = (over: Record<string, unknown> = {}) => ({
  title: "เลี้ยงข้าว",
  splitType: "equal",
  totalPrice: 100,
  description: "",
  items: [{ items: "ข้าวผัด", qty: 1, unit_price: 100, price: 100, line_total: 100 }],
  participants: people(),
  ...over,
});

async function makeDraft() {
  const res = await createDraft(new Request("http://localhost/api/bills/draft", { method: "POST", body: JSON.stringify(body()) }) as never);
  expect(res.status).toBe(201);
  return String(((await res.json()) as { bill: { _id: string } }).bill._id);
}

async function publishDraft(billId: string, over: Record<string, unknown> = {}) {
  const res = await publish(new Request(`http://localhost/api/bills/${billId}/publish`, { method: "PATCH", body: JSON.stringify(body(over)) }) as never, {
    params: Promise.resolve({ billId }),
  });
  return { status: res.status, error: ((await res.json().catch(() => null)) as { error?: string } | null)?.error };
}

describe("PATCH /api/bills/{id}/publish: what the create screen shows when it is refused", () => {
  it("refuses a draft that still holds an unclaimed Guest slot, and publishes nothing", async () => {
    const id = await makeDraft();
    expect(await publishDraft(id)).toEqual({ status: 400, error: GUEST_WAITING });
    const stored = await Bill.findById(id).lean();
    expect(stored?.stage).toBe("draft");
    expect(stored?.publishedAt).toBeUndefined();
    expect(await Bill.countDocuments({ stage: "active" })).toBe(0);
  });

  it("publishes the same body once the Guest has joined (the control: the guard is what refused above)", async () => {
    const id = await makeDraft();
    const slot = (await Bill.findById(id).lean())!.participants.find((p) => p.kind === "guest_placeholder")!;
    await Bill.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(id), "participants._id": slot._id },
      { $set: { "participants.$.kind": "guest", "participants.$.guestId": new mongoose.Types.ObjectId(), "participants.$.joinedAt": new Date() } },
    );
    expect((await publishDraft(id)).status).toBe(200);
    expect((await Bill.findById(id).lean())?.stage).toBe("active");
  });

  it("answers 404 with the draft-gone text for a draft that is no longer there, and creates nothing", async () => {
    const id = await makeDraft();
    await Bill.deleteOne({ _id: id });
    expect(await publishDraft(id, { participants: people("guest") })).toEqual({ status: 404, error: DRAFT_GONE });
    expect(await Bill.countDocuments({})).toBe(0);
  });

  it("answers 409 for a bill that is already open, and leaves the open bill as it was", async () => {
    const id = await makeDraft();
    await Bill.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { stage: "active", title: "เปิดแล้ว" } });
    expect(await publishDraft(id, { title: "ชื่อใหม่", participants: people("guest") })).toEqual({ status: 409, error: ALREADY_OPEN });
    expect((await Bill.findById(id).lean())?.title).toBe("เปิดแล้ว");
  });

  it("answers 409 when the draft changed between reading and saving (a Guest joined meanwhile), and publishes nothing", async () => {
    const id = await makeDraft();
    const slot = (await Bill.findById(id).lean())!.participants.find((p) => p.kind === "guest_placeholder")!;
    const guestId = new mongoose.Types.ObjectId();
    await Bill.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(id), "participants._id": slot._id },
      { $set: { "participants.$.kind": "guest", "participants.$.guestId": guestId, "participants.$.joinedAt": new Date() } },
    );
    // The route reads the draft; before it saves, someone else bumps the document's version.
    const real = Bill.findById.bind(Bill);
    vi.spyOn(Bill, "findById").mockImplementationOnce(((...args: Parameters<typeof real>) =>
      (async () => {
        const doc = await real(...args);
        await Bill.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $inc: { __v: 1 } });
        return doc;
      })()) as never);
    const joined = [people()[0], { kind: "guest", guestId: String(guestId), name: "Guest 1" }];
    expect(await publishDraft(id, { participants: joined })).toEqual({ status: 409, error: CHANGED });
    expect((await Bill.findById(id).lean())?.stage).toBe("draft");
  });
});
