import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

// Only the session source and redirect are mocked; authOptions' own jwt and
// session callbacks, mongoose and the database are real, so a role changed in
// the database shows up the way it does in the app.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  // Next's redirect() throws; the layout never continues after it.
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/components/admin/AdminNav", () => ({ default: () => null }));

import { authOptions } from "@/lib/authOptions";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import UserLayout from "@/app/(user)/layout";
import AdminLayout from "@/app/admin/layout";

const id = new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db!;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(clearTestMongo);

/** The session the app builds for a token, through authOptions' own callbacks. */
async function sessionFor(tokenRole: string | undefined) {
  const token = { id: String(id), email: "p@example.com", role: tokenRole, authTime: Date.now() - 60_000 };
  const checked = await authOptions.callbacks!.jwt!({ token } as never);
  return authOptions.callbacks!.session!({ session: { user: {}, expires: "" }, token: checked } as never);
}

async function insertAccount(role: string | undefined) {
  await db().collection("users").insertOne({
    _id: id,
    name: "p",
    email: "p@example.com",
    password: "x",
    disabledAt: null,
    ...(role === undefined ? {} : { role }),
  });
}

/** Where a layout sends the visitor, or "stays" when it renders the page. */
async function destination(layout: (p: { children: never }) => unknown): Promise<string> {
  try {
    await layout({ children: null as never });
    return "stays";
  } catch (e) {
    const m = /^REDIRECT:(.*)$/.exec((e as Error).message);
    if (!m) throw e;
    return m[1];
  }
}

async function loadAs(layout: Parameters<typeof destination>[0], tokenRole: string | undefined) {
  getServerSession.mockResolvedValueOnce(await sessionFor(tokenRole));
  return destination(layout);
}

describe("the User pages' layout", () => {
  it("sends an Admin to /admin", async () => {
    await insertAccount("admin");
    expect(await loadAs(UserLayout, "admin")).toBe("/admin");
  });

  it("lets a User in", async () => {
    await insertAccount("user");
    expect(await loadAs(UserLayout, "user")).toBe("stays");
  });

  it("treats an account stored with no role field as a User", async () => {
    await insertAccount(undefined);
    expect(await loadAs(UserLayout, undefined)).toBe("stays");
  });

  it("sends an account promoted since sign-in to /admin on the next load, without signing in again", async () => {
    await insertAccount("admin");
    // The cookie still says user, from before the promotion.
    expect(await loadAs(UserLayout, "user")).toBe("/admin");
  });

  it("lets an account demoted since sign-in use the User pages on the next load", async () => {
    await insertAccount("user");
    // The cookie still says admin, from before the demotion.
    expect(await loadAs(UserLayout, "admin")).toBe("stays");
  });

  it("sends a visitor with no session to the login page", async () => {
    getServerSession.mockResolvedValueOnce(null);
    expect(await destination(UserLayout)).toMatch(/^\/login/);
  });
});

describe("the admin layout", () => {
  it("lets an Admin in", async () => {
    await insertAccount("admin");
    expect(await loadAs(AdminLayout, "admin")).toBe("stays");
  });

  it("sends a User to /dashboard", async () => {
    await insertAccount("user");
    expect(await loadAs(AdminLayout, "user")).toBe("/dashboard");
  });

  it("sends an account with no role field to /dashboard", async () => {
    await insertAccount(undefined);
    expect(await loadAs(AdminLayout, undefined)).toBe("/dashboard");
  });

  it("opens the admin area for an account promoted since sign-in", async () => {
    await insertAccount("admin");
    expect(await loadAs(AdminLayout, "user")).toBe("stays");
  });

  it("sends an account demoted since sign-in to /dashboard", async () => {
    await insertAccount("user");
    expect(await loadAs(AdminLayout, "admin")).toBe("/dashboard");
  });

  it("sends a visitor with no session to the login page", async () => {
    getServerSession.mockResolvedValueOnce(null);
    expect(await destination(AdminLayout)).toMatch(/^\/login/);
  });
});
