import { describe, expect, it } from "vitest";
import { computeBillStatus } from "@/lib/billStatus";

describe("computeBillStatus", () => {
  it("is unpaid when the bill has no participants", () => {
    expect(computeBillStatus([])).toBe("unpaid");
  });

  it("is unpaid when nobody has paid", () => {
    expect(computeBillStatus([{ paymentStatus: "unpaid" }, {}])).toBe("unpaid");
  });

  it("is pending when some participants have paid or sent a slip", () => {
    expect(computeBillStatus([{ paymentStatus: "paid" }, { paymentStatus: "unpaid" }])).toBe("pending");
    expect(computeBillStatus([{ paymentStatus: "pending" }, { paymentStatus: "unpaid" }])).toBe("pending");
  });

  it("is paid only when every participant has paid", () => {
    expect(computeBillStatus([{ paymentStatus: "paid" }, { paymentStatus: "paid" }])).toBe("paid");
  });
});
