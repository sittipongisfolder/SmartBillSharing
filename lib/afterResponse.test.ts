import { afterEach, describe, expect, it, vi } from "vitest";

const { after } = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock("next/server", () => ({ after }));

import { afterResponse } from "@/lib/afterResponse";

afterEach(() => vi.restoreAllMocks());

describe("afterResponse", () => {
  it("hands the work to Next's after() and does not start it", () => {
    const work = vi.fn(async () => {});
    afterResponse("Mail", work);
    expect(after).toHaveBeenCalledTimes(1);
    expect(work).not.toHaveBeenCalled();
  });

  it("logs a failure under its name, with its codes only, and does not throw", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    afterResponse("Mail", async () => {
      throw Object.assign(new Error("554 <ann@example.com> blocked https://x.example/verify-email?token=SECRET"), {
        code: "EMESSAGE", responseCode: 554, response: "554 <ann@example.com> token=SECRET", rejected: ["ann@example.com"],
      });
    });
    await expect(after.mock.lastCall![0]()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    // A mail server's answer can quote the mail and the address.
    expect(log.mock.lastCall).toEqual([expect.stringContaining("Mail"), { name: "Error", code: "EMESSAGE", responseCode: 554 }]);
  });
});
