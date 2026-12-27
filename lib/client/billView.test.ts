import { describe, expect, it } from "vitest";
import { viewBill, type ApiBill, type ApiParticipant } from "./billView";

// GET /api/bills returns the rows as stored (issue #39).
const bill = (...rows: ApiParticipant[]): ApiBill => ({
  _id: "b",
  title: "Dinner",
  createdBy: { _id: "olive", name: "Olive" },
  participants: [{ userId: "olive", name: "Olive", amount: 100, paymentStatus: "paid" }, ...rows],
});
const ann = (over: ApiParticipant): ApiParticipant => ({ userId: { _id: "ann" }, name: "Ann", ...over });
const PART = ann({ amount: 150, paidAmount: 100, paymentStatus: "unpaid" });

describe("a bill as its viewer sees it", () => {
  it("counts only the difference a person who paid part still owes", () => {
    const b = bill(PART, { kind: "guest", guestId: "g", name: "Gus", amount: 80, paymentStatus: "unpaid" });
    expect(viewBill(b, "ann").myDue).toBe(50);
    expect(viewBill(b, "olive")).toMatchObject({ isOwner: true, owedToOwner: 130, myDue: 0 });
    expect(viewBill(b, "olive").unpaid).toHaveLength(2);
  });

  it.each<[string, ApiParticipant, number]>([
    ["unpaid", { amount: 100, paymentStatus: "unpaid" }, 100],
    ["paid before paidAmount existed", { amount: 100, paymentStatus: "paid" }, 0],
    ["an old 'pending' row", { amount: 100, paymentStatus: "pending" }, 0],
    ["overpaid", { amount: 70, paidAmount: 100, paymentStatus: "paid" }, 0],
    ["a share of 0", { amount: 0, paymentStatus: "unpaid" }, 0],
  ])("%s", (_name, row, due) => {
    expect(viewBill(bill(ann(row)), "ann").myDue).toBe(due);
    expect(viewBill(bill(ann(row)), "olive").owedToOwner).toBe(due);
  });

  it("owes nothing on the viewer's own bill, even with an old unpaid owner row", () => {
    const b = bill(PART);
    b.participants![0].paymentStatus = "unpaid";
    expect(viewBill(b, "olive").myDue).toBe(0);
  });

  it("owes nothing on a bill the viewer is not on", () => {
    expect(viewBill(bill(PART), "bob").myDue).toBe(0);
  });
});
