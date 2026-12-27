import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import Invite from "@/models/invite";
import { hashToken } from "@/lib/tokens";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { findUsableInviteLean } from "@/lib/inviteLookup";

const DAY = 24 * 60 * 60 * 1000;

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(clearTestMongo);

/** An invite in the old shape: no expiresAt, not joined, written straight to the collection. */
async function storeOldInvite(token: string, ageDays: number) {
  await Invite.collection.insertOne({
    billId: new mongoose.Types.ObjectId(),
    participantId: new mongoose.Types.ObjectId(),
    createdBy: new mongoose.Types.ObjectId(),
    tokenHash: hashToken(token),
    revoked: false,
    usedCount: 0,
    createdAt: new Date(Date.now() - ageDays * DAY),
    updatedAt: new Date(),
  });
}

describe("findUsableInviteLean: an invite made before expiry existed", () => {
  it("finds none for one 8 days old", async () => {
    await storeOldInvite("old", 8);
    expect(await findUsableInviteLean("old")).toBeNull();
  });

  it("finds one 3 days old", async () => {
    await storeOldInvite("young", 3);
    const found = await findUsableInviteLean("young");
    expect(found?.tokenHash).toBe(hashToken("young"));
  });
});
