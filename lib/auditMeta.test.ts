import { describe, expect, it } from "vitest";
import { auditMetaForDisplay, maskTypedEmail, scrubAuditMeta } from "@/lib/auditMeta";

describe("scrubAuditMeta", () => {
  it("drops every key that names a secret", () => {
    const out = scrubAuditMeta({ title: "Dinner", password: "x", resetToken: "y", apiKey: "z", otp: "1", linkCode: "2" });
    expect(out).toEqual({ title: "Dinner" });
  });

  it("drops secret keys inside nested objects and arrays", () => {
    const out = scrubAuditMeta({ changes: { name: "A", newPassword: "x" }, list: [{ token: "t", ok: 1 }] });
    expect(out).toEqual({ changes: { name: "A" }, list: [{ ok: 1 }] });
  });

  it("cuts long text to 300 characters", () => {
    const out = scrubAuditMeta({ note: "ก".repeat(500) });
    expect((out.note as string).length).toBe(300);
  });

  it("keeps numbers, booleans and null as they are", () => {
    expect(scrubAuditMeta({ total: -12.5, ok: false, none: null })).toEqual({ total: -12.5, ok: false, none: null });
  });

  it("keeps dates and other non-plain values as they are", () => {
    const at = new Date("2026-12-02T00:00:00Z");
    class Id { toString() { return "abc"; } }
    const id = new Id();
    const out = scrubAuditMeta({ at, id });
    expect(out.at).toBe(at);
    expect(out.id).toBe(id);
  });

  it("gives an empty object for no meta", () => {
    expect(scrubAuditMeta(undefined)).toEqual({});
  });
});

describe("maskTypedEmail", () => {
  it("keeps the first letter and the domain", () => {
    expect(maskTypedEmail("somchai@mail.com")).toBe("s***@mail.com");
  });

  it("hides text without an @ completely, as it may be a password", () => {
    expect(maskTypedEmail("MyPassw0rd")).toBe("***");
  });

  it("hides text that starts with an @", () => {
    expect(maskTypedEmail("@mail.com")).toBe("***");
  });

  it("hides a password that contains an @ but has no dot after it", () => {
    expect(maskTypedEmail("p@ssw0rd")).toBe("***");
  });
});

describe("auditMetaForDisplay", () => {
  it("masks an old failed sign-in row that kept the full text", () => {
    const shown = auditMetaForDisplay("LOGIN_FAILED", { email: "MySecret@pw", reason: "no account" });
    expect(shown.email).toBe("***");
  });

  it("keeps the address of a wrong password for a real account", () => {
    const shown = auditMetaForDisplay("LOGIN_FAILED", { email: "ann@test.com", reason: "wrong password" });
    expect(shown.email).toBe("ann@test.com");
  });

  it("leaves other actions alone", () => {
    expect(auditMetaForDisplay("BILL_CREATED", { title: "x" })).toEqual({ title: "x" });
  });
});
