import { describe, expect, it } from "vitest";
import { refusal } from "@/lib/adminAccountGuard";

describe("refusal", () => {
  it("answers the status with the message under `error`", async () => {
    const res = refusal(409, "ไม่ได้");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "ไม่ได้" });
  });
});
