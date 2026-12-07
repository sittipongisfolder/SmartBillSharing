import { describe, expect, it } from "vitest";
import { findDraftRowForLocalParticipant, isDraftGuestLike, isSelectableParticipant } from "./draftRows";
import type { Participant } from "./types";

const owner: Participant = { localId: "a", kind: "user", userId: "u1", name: "Owner" };
const g1: Participant = { localId: "b", kind: "guest_placeholder", name: "Guest 1" };
const g2: Participant = { localId: "c", kind: "guest_placeholder", name: "Guest 2" };
const local = [owner, g1, g2];

describe("findDraftRowForLocalParticipant", () => {
  const db = [
    { _id: "d-owner", kind: "user" as const, userId: "u1" },
    { _id: "d-g1", kind: "guest_placeholder" as const },
    { _id: "d-g2", kind: "guest" as const, guestId: "gid2" },
  ];

  it("finds the row by the server's participant id first", () => {
    const row = findDraftRowForLocalParticipant(local, { ...g2, participantId: "d-g1" }, db);
    expect(row?._id).toBe("d-g1");
  });

  it("finds a user by userId", () => {
    expect(findDraftRowForLocalParticipant(local, owner, db)?._id).toBe("d-owner");
  });

  it("a user with no account chosen matches nothing", () => {
    const blank: Participant = { localId: "z", kind: "user", name: "" };
    expect(findDraftRowForLocalParticipant([...local, blank], blank, db)).toBeUndefined();
  });

  it("finds a guest by its position among the guests (two guests of the same name stay apart)", () => {
    expect(findDraftRowForLocalParticipant(local, g1, db)?._id).toBe("d-g1");
    expect(findDraftRowForLocalParticipant(local, g2, db)?._id).toBe("d-g2");
    const twins = [
      { localId: "t1", kind: "guest_placeholder" as const, name: "Guest" },
      { localId: "t2", kind: "guest_placeholder" as const, name: "Guest" },
    ];
    const dbTwins = [
      { _id: "x1", kind: "guest_placeholder" as const, name: "Guest" },
      { _id: "x2", kind: "guest_placeholder" as const, name: "Guest" },
    ];
    expect(findDraftRowForLocalParticipant(twins, twins[1], dbTwins)?._id).toBe("x2");
  });

  it("an id the server does not know falls back to the kind's match", () => {
    expect(findDraftRowForLocalParticipant(local, { ...owner, participantId: "gone" }, db)?._id).toBe("d-owner");
  });

  it("a guest row not in the list matches nothing", () => {
    expect(findDraftRowForLocalParticipant(local, { ...g1, localId: "nope" }, db)).toBeUndefined();
    expect(findDraftRowForLocalParticipant(local, g2, [db[0]])).toBeUndefined();
  });
});

describe("isDraftGuestLike", () => {
  it("is true for guests, placeholders and any row with a guestId", () => {
    expect(isDraftGuestLike({ kind: "guest" })).toBe(true);
    expect(isDraftGuestLike({ kind: "guest_placeholder" })).toBe(true);
    expect(isDraftGuestLike({ guestId: "g" })).toBe(true);
    expect(isDraftGuestLike({ kind: "user", userId: "u" })).toBe(false);
  });
});

describe("isSelectableParticipant", () => {
  it("needs a name, and a user needs an account", () => {
    expect(isSelectableParticipant(owner)).toBe(true);
    expect(isSelectableParticipant(g1)).toBe(true);
    expect(isSelectableParticipant({ ...owner, userId: "" })).toBe(false);
    expect(isSelectableParticipant({ ...g1, name: "  " })).toBe(false);
  });
});
