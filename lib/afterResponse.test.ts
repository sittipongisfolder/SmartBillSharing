import { afterEach, describe, expect, it, vi } from "vitest";

const { after } = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock("next/server", () => ({ after }));

import { afterResponse } from "@/lib/afterResponse";

afterEach(() => vi.restoreAllMocks());

describe("afterResponse", () => {
  it("starts the work at once and hands Next its promise: a function would wait for a person who has left", async () => {
    let done = false;
    afterResponse("Mail", async () => { await Promise.resolve(); done = true; });
    expect(done).toBe(false);
    expect(after.mock.lastCall![0]).toBeInstanceOf(Promise);
    await after.mock.lastCall![0];
    expect(done).toBe(true);
  });

  it("outside a request, where after() throws, the work is done all the same", async () => {
    after.mockImplementationOnce(() => { throw new Error("outside a request scope"); });
    const work = vi.fn(async () => {});
    expect(() => afterResponse("Mail", work)).not.toThrow();
    await vi.waitFor(() => expect(work).toHaveBeenCalledTimes(1));
  });

  it("logs a failure under its name, with its codes only, and does not throw", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    afterResponse("Mail", async () => {
      throw Object.assign(new Error("554 <ann@example.com> blocked https://x.example/verify-email?token=SECRET"), {
        code: "EMESSAGE", responseCode: 554, response: "554 <ann@example.com> token=SECRET", rejected: ["ann@example.com"],
      });
    });
    await expect(after.mock.lastCall![0]).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    // A mail server's answer can quote the mail and the address.
    expect(log.mock.lastCall).toEqual([expect.stringContaining("Mail"), { name: "Error", code: "EMESSAGE", responseCode: 554 }]);
  });
});
