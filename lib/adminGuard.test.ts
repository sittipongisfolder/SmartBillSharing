import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import AdminGuard from "@/models/adminGuard";
import { withAdminGuard } from "@/lib/adminGuard";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(clearTestMongo);

const lease = () => AdminGuard.findOne({}).lean();
const setExpiry = (ms: number) => AdminGuard.updateMany({}, { $set: { expiresAt: new Date(Date.now() + ms) } });

it("a holder that works longer than the lease keeps the lock: it is renewed", async () => {
  await withAdminGuard(async () => {
    await setExpiry(4_000);
    await new Promise((r) => setTimeout(r, 3_500));
    expect((await lease())!.expiresAt.getTime() - Date.now()).toBeGreaterThan(5_000);
  });
  expect(await lease()).toBeNull();
}, 15_000);

it("held() is true for the holder, also when the lease ended but nobody took it, and renews it", async () => {
  await withAdminGuard(async (held) => {
    expect(await held()).toBe(true);
    await setExpiry(-1);
    expect(await held()).toBe(true);
    expect((await lease())!.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});

it("held() is false once another request took the lock, and after that one gave it back", async () => {
  await withAdminGuard(async (held) => {
    await setExpiry(-1);
    await withAdminGuard(async (theirs) => {
      expect(await theirs()).toBe(true);
      expect(await held()).toBe(false);
    });
    expect(await held()).toBe(false);
  });
});
