import { describe, expect, it } from "vitest";
import { applyEqualSplit, cleanItems, mergeParticipants, resolveItems, settleStatuses } from "@/lib/billDraft";

const OWNER = "507f1f77bcf86cd799439011";
const ANN = "507f1f77bcf86cd799439012";
const GUEST = "507f1f77bcf86cd799439099";

describe("cleanItems", () => {
  it("uses the printed line total before the price and quantity × unit", () => {
    const [a, b, c] = cleanItems([
      { items: "ไก่ย่าง", qty: 3, unit_price: 33.33, line_total: 100 },
      { items: "ส้มตำ", price: 60 },
      { items: "น้ำ", qty: 2, unit_price: 15 },
    ]);
    expect(a.price).toBe(100);
    expect(b.price).toBe(60);
    expect(c.price).toBe(30);
  });

  it("drops a row without a name and turns a negative price into 0", () => {
    const rows = cleanItems([{ items: "  " }, { items: "x", price: -5 }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].price).toBe(0);
  });

  it("is empty for anything that is not a list", () => {
    expect(cleanItems(undefined)).toEqual([]);
    expect(cleanItems({ items: "x" })).toEqual([]);
  });
});

describe("mergeParticipants", () => {
  it("puts the owner on the bill, first, when the page left them out", () => {
    const rows = mergeParticipants({
      body: [{ kind: "user", userId: ANN, name: "ann", amount: 50 }],
      existing: [],
      ownerId: OWNER,
      ownerName: "owner",
    })!;
    expect(rows.map((r) => r.userId)).toEqual([OWNER, ANN]);
    expect(rows[0].paymentStatus).toBe("paid");
  });

  it("keeps one row per account", () => {
    const rows = mergeParticipants({
      body: [
        { kind: "user", userId: ANN, name: "ann" },
        { kind: "user", userId: ANN, name: "ann again" },
      ],
      existing: [],
      ownerId: OWNER,
      ownerName: "owner",
    })!;
    expect(rows.filter((r) => r.userId === ANN)).toHaveLength(1);
  });

  it("keeps a guest who already joined, even when the page still calls the slot a placeholder", () => {
    const rows = mergeParticipants({
      body: [{ kind: "guest_placeholder", participantId: "507f1f77bcf86cd799439031", name: "Guest 1" }],
      existing: [{ _id: "507f1f77bcf86cd799439031", kind: "guest", guestId: GUEST, name: "นัท" }],
      ownerId: OWNER,
      ownerName: "owner",
    })!;
    const guest = rows.find((r) => r.kind === "guest");
    expect(guest?.name).toBe("นัท");
    expect(String(guest?.guestId)).toBe(GUEST);
  });

  it("does not take a guest id the bill does not already hold", () => {
    const rows = mergeParticipants({
      body: [{ kind: "guest", guestId: GUEST, name: "someone" }],
      existing: [],
      ownerId: OWNER,
      ownerName: "owner",
    })!;
    expect(rows.some((r) => r.kind === "guest")).toBe(false);
  });

  it("reads an older 'pending' row as paid", () => {
    const rows = mergeParticipants({
      body: [{ kind: "user", userId: ANN, name: "ann" }],
      existing: [{ kind: "user", userId: ANN, name: "ann", paymentStatus: "pending" }],
      ownerId: OWNER,
      ownerName: "owner",
    })!;
    expect(rows.find((r) => r.userId === ANN)?.paymentStatus).toBe("paid");
  });

  it("refuses more people than a bill takes", () => {
    const body = Array.from({ length: 51 }, (_, i) => ({ kind: "guest_placeholder", name: `Guest ${i}` }));
    expect(mergeParticipants({ body, existing: [], ownerId: OWNER, ownerName: "owner" })).toBeNull();
  });
});

describe("applyEqualSplit and settleStatuses", () => {
  const base = mergeParticipants({
    body: [{ kind: "user", userId: ANN, name: "ann" }],
    existing: [],
    ownerId: OWNER,
    ownerName: "owner",
  })!;

  it("shares the total equally to the satang", () => {
    expect(applyEqualSplit(base, 100.01).map((p) => p.amount)).toEqual([50.01, 50]);
  });

  it("starts the owner and a share of 0 as paid, everyone else unpaid", () => {
    const settled = settleStatuses(
      base.map((p) => ({ ...p, amount: p.userId === ANN ? 0 : 100, paymentStatus: "unpaid" as const })),
      OWNER,
    );
    expect(settled.map((p) => p.paymentStatus)).toEqual(["paid", "paid"]);
    const owing = settleStatuses(
      base.map((p) => ({ ...p, amount: 50, paymentStatus: "unpaid" as const })),
      OWNER,
    );
    expect(owing.map((p) => p.paymentStatus)).toEqual(["paid", "unpaid"]);
  });
});

describe("resolveItems", () => {
  it("ties each item to the participants the page picked, by their keys", () => {
    const people = mergeParticipants({
      body: [{ kind: "user", userId: ANN, name: "ann" }],
      existing: [],
      ownerId: OWNER,
      ownerName: "owner",
    })!;
    const [item] = resolveItems(
      cleanItems([{ items: "x", price: 10, assignedParticipantKeys: [`user:${ANN}`, `user:${ANN}`, "user:nobody"] }]),
      people,
    );
    const ann = people.find((p) => p.userId === ANN)!;
    expect(item.assignedParticipantIds).toEqual([String(ann._id)]);
  });
});
