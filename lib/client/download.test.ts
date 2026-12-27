import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api";
import { fetchFile } from "@/lib/client/download";

const FILE = { "content-type": "application/json; charset=utf-8", "content-disposition": 'attachment; filename="smartbill-user-1-2026-12-27.json"' };
const answer = (body: BodyInit | null, init: ResponseInit = {}) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, init)));
const failure = async () => (await fetchFile("/x").catch((e: unknown) => e)) as ApiError;

afterEach(() => vi.unstubAllGlobals());

describe("fetchFile", () => {
  it("gives the file as sent, under the server's name", async () => {
    answer('{"name":"แอน"}', { headers: FILE });
    const { name, blob } = await fetchFile("/x");
    expect([name, await blob.text()]).toEqual(["smartbill-user-1-2026-12-27.json", '{"name":"แอน"}']);
  });

  it("keeps a refusal out of the file: the server's Thai text is thrown", async () => {
    answer(JSON.stringify({ ok: false, error: "บัญชีนี้ถูกลบแล้ว" }), { status: 409 });
    const e = await failure();
    expect(e).toBeInstanceOf(ApiError);
    expect([e.message, e.status]).toEqual(["บัญชีนี้ถูกลบแล้ว", 409]);
  });

  it("does not take a page for the file (a sign-in page answered with 200)", async () => {
    answer("<html>", { headers: { "content-type": "text/html" } });
    expect((await failure()).message).toMatch(/[฀-๿]/);
  });

  it("throws in Thai when the connection fails, at once or half way", async () => {
    const offline = "เชื่อมต่อไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง";
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    expect((await failure()).message).toBe(offline);
    let sent = false;
    answer(
      new ReadableStream({
        pull(c) {
          if (sent) return c.error(new TypeError("cut"));
          sent = true;
          c.enqueue(new TextEncoder().encode('{"half":'));
        },
      }),
      { headers: FILE },
    );
    expect((await failure()).message).toBe(offline);
  });
});
