import { describe, expect, it } from "vitest";
import { AUDIT_GROUPS, auditActionLabel, auditReasonLabel } from "@/lib/auditLabels";

describe.each(["ADMIN_USER_EXPORTED", "ADMIN_USER_DELETED", "ADMIN_USER_DELETE_STOPPED"])("the action %s", (action) => {
  it("has a Thai label and is found under the admin group", () => {
    expect(auditActionLabel(action)).toMatch(/^[฀-๿]+$/);
    expect(AUDIT_GROUPS.find((g) => (g.actions as string[]).includes(action))?.key).toBe("admin");
  });
});

it("EMAIL_VERIFIED has a Thai label and is found under the account group", () => {
  expect(auditActionLabel("EMAIL_VERIFIED")).toMatch(/^[฀-๿]+$/);
  expect(AUDIT_GROUPS.find((g) => (g.actions as string[]).includes("EMAIL_VERIFIED"))?.key).toBe("account");
});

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
