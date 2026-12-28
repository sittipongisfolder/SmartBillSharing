import { describe, expect, it } from "vitest";
import { nettedOwners, netRows, type TripBill } from "@/lib/client/trip";

// Ann paid the hotel (3,000), Bob the dinner (900), each split by three.
const bill = (_id: string, ownerId: string, each: number): TripBill => ({
  _id,
  title: _id,
  ownerId,
  total: each * 3,
  createdAt: "",
  receiptImageUrl: "",
  chargeLines: [],
  items: [],
  shares: ["a", "b", "c"].map((userId) => ({ userId, amount: each })),
});
const trip = {
  bills: [bill("hotel", "a", 1000), bill("dinner", "b", 300)],
  money: [
    { userId: "a", paid: 3000, share: 1300, net: 1700 },
    { userId: "b", paid: 900, share: 1300, net: -400 },
    { userId: "c", paid: 0, share: 1300, net: -1300 },
  ],
  transfers: [
    { _id: "1", from: "c", to: "a", amount: 1300, status: "unpaid" as const, paidAt: null, byHand: false },
    { _id: "2", from: "b", to: "a", amount: 400, status: "unpaid" as const, paidAt: null, byHand: false },
  ],
};

describe("where a person's sum comes from", () => {
  it.each(["a", "b", "c"])("sums to the Net of %s without its sign", (id) => {
    const rows = netRows(trip, id);
    expect(rows.reduce((sum, r) => sum + r.amount, 0)).toBe(Math.abs(trip.money.find((m) => m.userId === id)!.net));
  });

  it("takes off what the person paid for others", () => {
    expect(netRows(trip, "b").map((r) => [r.title, r.own, r.amount])).toEqual([
      ["hotel", false, 1000],
      ["dinner", true, -600],
    ]);
  });

  it("names the Owner who is paid nothing though a Share is owed", () => {
    expect(nettedOwners(trip, "c")).toEqual(["b"]);
    expect(nettedOwners(trip, "b")).toEqual([]);
    expect(nettedOwners(trip, "a")).toEqual(["b"]);
  });
});
