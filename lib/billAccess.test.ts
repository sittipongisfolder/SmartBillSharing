import { describe, expect, it } from "vitest";
import { idOf, isBillOwner, isBillParticipant, redactSlipsForViewer } from "@/lib/billAccess";

const slip = (url: string) => ({ imageUrl: url, reference: "ref-" + url });

const bill = {
  title: "Dinner",
  createdBy: { _id: "owner", name: "Owner" },
  participants: [
    { userId: "owner", name: "Owner", slipInfo: undefined },
    { userId: { _id: "ann" }, name: "Ann", slipInfo: slip("ann.jpg") },
    { userId: "bob", name: "Bob", slipInfo: slip("bob.jpg") },
    { userId: undefined, guestId: "g1", name: "Guest", slipInfo: slip("guest.jpg") },
  ],
};

describe("idOf", () => {
  it("reads a string, a populated document and an ObjectId-like value", () => {
    expect(idOf("abc")).toBe("abc");
    expect(idOf({ _id: "abc", name: "x" })).toBe("abc");
    expect(idOf({ toString: () => "abc" })).toBe("abc");
  });

  it("is empty for a missing value or a plain object without an id", () => {
    expect(idOf(undefined)).toBe("");
    expect(idOf(null)).toBe("");
    expect(idOf({ name: "x" })).toBe("");
  });
});

describe("bill roles", () => {
  it("knows the owner and the participants", () => {
    expect(isBillOwner(bill, "owner")).toBe(true);
    expect(isBillOwner(bill, "ann")).toBe(false);
    expect(isBillParticipant(bill, "ann")).toBe(true);
    expect(isBillParticipant(bill, "stranger")).toBe(false);
  });

  it("never matches an empty viewer id, even against a guest row with no userId", () => {
    expect(isBillOwner(bill, "")).toBe(false);
    expect(isBillParticipant(bill, "")).toBe(false);
  });
});

describe("redactSlipsForViewer", () => {
  it("lets the owner see every slip", () => {
    expect(redactSlipsForViewer(bill, "owner")).toBe(bill);
  });

  it("lets a participant see only their own slip", () => {
    const seen = redactSlipsForViewer(bill, "ann").participants;
    expect(seen.map((p) => p.slipInfo?.imageUrl)).toEqual([undefined, "ann.jpg", undefined, undefined]);
    expect(seen.map((p) => p.name)).toEqual(["Owner", "Ann", "Bob", "Guest"]);
  });

  it("shows no slip at all to a viewer with no id", () => {
    const seen = redactSlipsForViewer(bill, "").participants;
    expect(seen.every((p) => p.slipInfo === undefined)).toBe(true);
  });
});
