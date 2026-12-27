import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// Only the session layer is mocked; the route, mongoose and the database are real.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import User from "@/models/user";
import Bill from "@/models/bill";
import FriendRelation from "@/models/friendRelation";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { PATCH } from "@/app/api/admin/users/[userId]/route";

// The words come from the ticket (#27): this account already splits bills;
// create a separate admin account.
const REFUSAL = "บัญชีนี้ใช้แบ่งบิลอยู่แล้ว กรุณาสร้างบัญชีผู้ดูแลระบบแยกต่างหาก";
const NO_ADMIN_LEFT = "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน";

const oid = () => new mongoose.Types.ObjectId();
let admin: string;
let other: string;
let target: string;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  const mk = (n: string, extra: object = {}) => ({ _id: oid(), name: n, email: `${n}@example.com`, password: "x", ...extra });
  const docs = [mk("admin", { role: "admin", disabledAt: null }), mk("other"), mk("target")];
  // "target" has no role field at all: the oldest account shape.
  await User.collection.insertMany(docs);
  [admin, other, target] = docs.map((d) => String(d._id));
});

function patch(targetId: string, body: object) {
  getServerSession.mockResolvedValueOnce({ user: { id: admin, email: "admin@example.com", role: "admin" } });
  const req = new Request("http://localhost/api/admin/users/" + targetId, { method: "PATCH", body: JSON.stringify(body) });
  return PATCH(req, { params: Promise.resolve({ userId: targetId }) }).then(async (res) => ({
    status: res.status,
    body: (await res.json()) as { ok: boolean; error?: string },
  }));
}

const promote = () => patch(target, { action: "set-role", role: "admin" });
const roleOf = async (id: string) => (await User.collection.findOne({ _id: new mongoose.Types.ObjectId(id) }))?.role;

const bill = (extra: object) => ({ _id: oid(), title: "t", totalPrice: 100, participants: [], ...extra });
const friend = (status: string, requester: string, addressee: string) => ({
  _id: oid(),
  pairKey: [requester, addressee].sort().join(":"),
  requesterId: new mongoose.Types.ObjectId(requester),
  addresseeId: new mongoose.Types.ObjectId(addressee),
  status,
});

describe("promotion refused for an account that already splits bills", () => {
  const T = () => new mongoose.Types.ObjectId(target);
  const O = () => new mongoose.Types.ObjectId(other);
  const cases: Array<[string, () => Promise<unknown>]> = [
    ["created a draft bill", () => Bill.collection.insertOne(bill({ createdBy: T(), stage: "draft" }))],
    ["created an active bill", () => Bill.collection.insertOne(bill({ createdBy: T(), stage: "active" }))],
    ["created a bill with no stage field (old shape)", () => Bill.collection.insertOne(bill({ createdBy: T() }))],
    [
      "is a participant on a bill",
      () => Bill.collection.insertOne(bill({ createdBy: O(), stage: "active", participants: [{ kind: "user", userId: T(), name: "t", amount: 50 }] })),
    ],
    [
      "is a participant whose row has no kind (old shape)",
      () => Bill.collection.insertOne(bill({ createdBy: O(), stage: "active", participants: [{ userId: T(), name: "t", amount: 50 }] })),
    ],
    [
      "is a participant on a draft bill",
      () => Bill.collection.insertOne(bill({ createdBy: O(), stage: "draft", participants: [{ kind: "user", userId: T(), name: "t", amount: 0 }] })),
    ],
    ["sent a pending request", () => FriendRelation.collection.insertOne(friend("pending", target, other))],
    ["received a pending request", () => FriendRelation.collection.insertOne(friend("pending", other, target))],
    ["has an accepted friend (as requester)", () => FriendRelation.collection.insertOne(friend("accepted", target, other))],
    ["has an accepted friend (as addressee)", () => FriendRelation.collection.insertOne(friend("accepted", other, target))],
  ];

  it.each(cases)("%s: 409 and the role is unchanged", async (_name, seed) => {
    await seed();
    const res = await promote(); // would write { role: "admin" } if it got through
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(REFUSAL);
    expect(await roleOf(target)).toBeUndefined();
  });
});

describe("promotion allowed when nothing splits bills", () => {
  const cases: Array<[string, () => Promise<unknown>]> = [
    ["no history at all", async () => {}],
    ["only a rejected friend request", () => FriendRelation.collection.insertOne(friend("rejected", other, target))],
    ["only a canceled friend request", () => FriendRelation.collection.insertOne(friend("canceled", target, other))],
    ["only a request stored as 'cancelled' (other spelling)", () => FriendRelation.collection.insertOne(friend("cancelled", target, other))],
    [
      "only a LINE link",
      () => User.collection.updateOne({ _id: new mongoose.Types.ObjectId(target) }, { $set: { line: { userId: "U123", linkedAt: new Date() } } }),
    ],
    [
      "a bill that only lists a guest and another user",
      () => Bill.collection.insertOne(bill({ createdBy: new mongoose.Types.ObjectId(other), participants: [{ kind: "guest", guestId: oid(), name: "g", amount: 1 }] })),
    ],
  ];

  it.each(cases)("%s: promoted", async (_name, seed) => {
    await seed();
    const res = await promote();
    expect(res.status).toBe(200);
    expect(await roleOf(target)).toBe("admin");
  });
});

describe("the rule only applies to promotion", () => {
  it("demoting an account that holds bills and friends still works", async () => {
    await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(target) }, { $set: { role: "admin", disabledAt: null } });
    await Bill.collection.insertOne(bill({ createdBy: new mongoose.Types.ObjectId(target), stage: "active" }));
    await FriendRelation.collection.insertOne(friend("accepted", target, other));
    const res = await patch(target, { action: "set-role", role: "user" });
    expect(res.status).toBe(200);
    expect(await roleOf(target)).toBe("user");
  });

  it("demoting the last active admin is still refused", async () => {
    // "admin" is the only active admin; a second admin acts on it.
    const second = oid();
    await User.collection.insertOne({ _id: second, name: "s", email: "s@example.com", password: "x", role: "admin", disabledAt: new Date() });
    getServerSession.mockResolvedValueOnce({ user: { id: String(second), email: "s@example.com", role: "admin" } });
    const req = new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify({ action: "set-role", role: "user" }) });
    const res = await PATCH(req, { params: Promise.resolve({ userId: admin }) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(NO_ADMIN_LEFT);
    expect(await roleOf(admin)).toBe("admin");
  });
});
