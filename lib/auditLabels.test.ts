import { describe, expect, it } from "vitest";
import { auditReasonLabel } from "@/lib/auditLabels";

describe("auditReasonLabel", () => {
  it("shows the rate-limit refusal in Thai, not the stored English text", () => {
    const label = auditReasonLabel("too many tries");
    expect(label).not.toBe("too many tries");
    expect(/[฀-๿]/.test(label)).toBe(true);
  });

  it("keeps an unknown reason as it was stored", () => {
    expect(auditReasonLabel("something new")).toBe("something new");
  });
});
