import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mongoose from "mongoose";

// The route, mongoose and the database are real; nothing is mocked.
import Invite from "@/models/invite";
import { hashToken } from "@/lib/tokens";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { POST } from "@/app/api/guest/join/route";

const EXPIRED = "ลิงก์เชิญนี้ใช้ไม่ได้หรือหมดอายุแล้ว";
const NO_BILL = "ไม่พบบิลนี้ อาจถูกลบหรือฉบับร่างหมดอายุแล้ว";
const DAY = 24 * 60 * 60 * 1000;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(clearTestMongo);

/** An invite in the old shape: no expiresAt, written straight to the collection. */
async function storeOldInvite(token: string, ageDays: number) {
  await Invite.collection.insertOne({
    billId: new mongoose.Types.ObjectId(),
    participantId: new mongoose.Types.ObjectId(),
    createdBy: new mongoose.Types.ObjectId(),
    tokenHash: hashToken(token),
    revoked: false,
    maxUses: null,
    usedCount: 0,
    createdAt: new Date(Date.now() - ageDays * DAY),
    updatedAt: new Date(),
  });
}

async function join(token: string) {
  const form = new FormData();
  form.set("token", token);
  form.set("displayName", "Somchai");
  const res = await POST(new Request("http://localhost/api/guest/join", { method: "POST", body: form }));
  return { status: res.status, error: ((await res.json().catch(() => null)) as { error?: string } | null)?.error };
}

describe("POST /api/guest/join: an invite made before expiry existed", () => {
  it("refuses one 8 days old that nobody joined through", async () => {
    await storeOldInvite("old-token", 8);
    expect(await join("old-token")).toEqual({ status: 404, error: EXPIRED });
  });

  it("still finds one 3 days old (it goes on to the bill, which is missing here)", async () => {
    await storeOldInvite("young-token", 3);
    expect(await join("young-token")).toEqual({ status: 404, error: NO_BILL });
  });
});
