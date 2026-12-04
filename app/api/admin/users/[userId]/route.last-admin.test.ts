import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// Only the session layer is mocked; the route, mongoose and the database are real.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import User from "@/models/user";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { PATCH } from "@/app/api/admin/users/[userId]/route";

const NO_ADMIN_LEFT = "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน";

let a: string;
let b: string;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);

beforeEach(async () => {
  await clearTestMongo();
  const docs = ["a", "b"].map((n) => ({
    _id: new mongoose.Types.ObjectId(),
    name: n,
    email: `${n}@example.com`,
    password: "x",
    role: "admin",
    disabledAt: null,
  }));
  await User.collection.insertMany(docs);
  [a, b] = docs.map((d) => String(d._id));
});

afterEach(() => vi.restoreAllMocks());

/**
 * Forces the bad interleaving: each "other admins" count is held until both
 * requests have counted (or 400 ms pass). Without a lock both counts happen
 * before either write. With the lock the second request cannot count until the
 * first has finished, so the timeout lets the first one go on.
 */
function holdAfterCount(ms = 400) {
  const original = User.countDocuments.bind(User);
  let counted = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(User, "countDocuments").mockImplementation(((...args: Parameters<typeof original>) => {
    const query = original(...args);
    return {
      then: (ok: (n: number) => unknown, fail: (e: unknown) => unknown) =>
        Promise.resolve(query)
          .then(async (n) => {
            counted += 1;
            if (counted >= 2) release();
            await Promise.race([both, new Promise((r) => setTimeout(r, ms))]);
            return n;
          })
          .then(ok, fail),
    };
  }) as never);
}

/** Sessions are handed out in call order; PATCH asks for its session first thing. */
function patch(actorId: string, targetId: string, body: object) {
  getServerSession.mockResolvedValueOnce({ user: { id: actorId, email: "x@example.com", role: "admin" } });
  const req = new Request("http://localhost/api/admin/users/" + targetId, { method: "PATCH", body: JSON.stringify(body) });
  return PATCH(req, { params: Promise.resolve({ userId: targetId }) }).then(async (res) => ({
    status: res.status,
    body: (await res.json()) as { ok: boolean; error?: string },
  }));
}

const activeAdmins = () => User.countDocuments({ role: "admin", disabledAt: null });

describe("PATCH /api/admin/users/[userId]: the last active admin", () => {
  const cases: Array<[string, object, object]> = [
    ["demoting each other", { action: "set-role", role: "user" }, { action: "set-role", role: "user" }],
    ["suspending each other", { action: "suspend" }, { action: "suspend" }],
    ["one demoting and one suspending the other", { action: "set-role", role: "user" }, { action: "suspend" }],
  ];

  it.each(cases)("two admins %s at once: one is refused and an admin stays", async (_name, bodyA, bodyB) => {
    holdAfterCount();
    const results = await Promise.all([patch(a, b, bodyA), patch(b, a, bodyB)]);

    expect(results.filter((r) => r.status === 409 && r.body.error === NO_ADMIN_LEFT)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await activeAdmins()).toBeGreaterThanOrEqual(1);
  });

  it("a lone demotion works while another admin is active, and the lock is free afterwards", async () => {
    expect((await patch(a, b, { action: "set-role", role: "user" })).status).toBe(200);
    // Two more calls straight after: the first one released the lock.
    const second = await patch(a, b, { action: "set-role", role: "admin" });
    expect(second.status).toBe(200);
    expect((await patch(b, a, { action: "suspend" })).status).toBe(200);
  });
});

describe("PATCH /api/admin/users/[userId]: the acting admin is checked again under the lock", () => {
  it("an admin demoted while their request waits for the lock is refused, and the target stays admin", async () => {
    const c = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id: c, name: "c", email: "c@example.com", password: "x", role: "admin", disabledAt: null });

    // A's request holds the lock: its "other admins" count waits for the gate.
    const original = User.countDocuments.bind(User);
    let holding!: () => void;
    const aHoldsLock = new Promise<void>((resolve) => (holding = resolve));
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    vi.spyOn(User, "countDocuments").mockImplementationOnce(((...args: Parameters<typeof original>) => {
      const query = original(...args);
      return {
        then: (ok: (n: number) => unknown, fail: (e: unknown) => unknown) =>
          Promise.resolve(query)
            .then(async (n) => {
              holding();
              await gate;
              return n;
            })
            .then(ok, fail),
      };
    }) as never);

    const demoteB = patch(a, b, { action: "set-role", role: "user" });
    await aHoldsLock;
    // B passed requireAdmin when it was still an admin; now it waits for the lock.
    const demoteC = patch(b, String(c), { action: "set-role", role: "user" });
    await new Promise((r) => setTimeout(r, 150));
    openGate();

    expect((await demoteB).status).toBe(200);
    const refused = await demoteC;
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("สำหรับผู้ดูแลระบบเท่านั้น");
    expect((await User.findById(c).lean())?.role).toBe("admin");
  });
});
