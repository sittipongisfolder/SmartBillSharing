import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// #133: the home page's list of drafts. The session is mocked; the route,
// mongoose and the database are real.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { GET } from "@/app/api/bills/draft/route";

const owner = new mongoose.Types.ObjectId();
const friend = new mongoose.Types.ObjectId();
const deleted = new mongoose.Types.ObjectId();
const HOUR = 60 * 60 * 1000;
const inHours = (n: number) => new Date(Date.now() + n * HOUR);
const bills = () => mongoose.connection.db!.collection("bills");
const row = (userId: mongoose.Types.ObjectId, name: string) => ({ _id: new mongoose.Types.ObjectId(), kind: "user", userId, name, amount: 0 });
const waiting = () => ({ _id: new mongoose.Types.ObjectId(), kind: "guest_placeholder", name: "Guest 1", amount: 0 });
const draft = (title: string, more: object = {}) => ({
  title, stage: "draft", createdBy: owner, totalPrice: 300, createdAt: inHours(-1), draftExpiresAt: inHours(5),
  participants: [row(owner, "Owner"), row(friend, "Friend")], ...more,
});

async function listFor(id: mongoose.Types.ObjectId | null) {
  getServerSession.mockResolvedValueOnce(id && { user: { id: String(id), name: "x", email: "x@example.com", role: "user" } });
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  await clearTestMongo();
  await mongoose.connection.db!.collection("users").insertMany([
    { _id: owner, name: "Owner", email: "owner@example.com", role: "user" },
    { _id: friend, name: "Friend", email: "friend@example.com", role: "user" },
    { _id: deleted, name: "Gone", role: "user", deletedAt: new Date() },
  ]);
});

it("lists the owner's drafts, the newest first, with what each waits for", async () => {
  await bills().insertMany([
    draft("Old", { createdAt: inHours(-3), participants: [row(owner, "Owner"), row(deleted, "Gone")] }),
    draft("New", { participants: [row(owner, "Owner"), waiting(), waiting()] }),
  ]);
  const { status, body } = await listFor(owner);
  expect(status).toBe(200);
  expect(body.drafts).toEqual([
    { _id: expect.any(String), title: "New", totalPrice: 300, people: 3, waitingGuests: 2, hasDeleted: false, shop: null, expiresAt: expect.any(String) },
    { _id: expect.any(String), title: "Old", totalPrice: 300, people: 2, waitingGuests: 0, hasDeleted: true, shop: null, expiresAt: expect.any(String) },
  ]);
});

it("leaves out opened bills, expired drafts and other people's drafts", async () => {
  await bills().insertMany([
    draft("Opened", { stage: "active" }),
    draft("Expired", { draftExpiresAt: inHours(-0.01) }),
    draft("Friend's own", { createdBy: friend }),
    draft("Mine"),
  ]);
  expect((await listFor(owner)).body.drafts.map((d: { title: string }) => d.title)).toEqual(["Mine"]);
});

it("shows a friend on the draft nothing", async () => {
  await bills().insertOne(draft("Mine"));
  expect((await listFor(friend)).body).toEqual({ drafts: [] });
});

it("refuses a caller who is not signed in", async () => {
  await bills().insertOne(draft("Mine"));
  const { status, body } = await listFor(null);
  expect(status).toBe(401);
  expect(body.drafts).toBeUndefined();
});
