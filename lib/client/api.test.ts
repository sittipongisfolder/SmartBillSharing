import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, errorText } from "@/lib/client/api";

const answer = (body: string | null, init: ResponseInit = {}) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, init)));
const failure = async (url = "/api/x") => (await api(url).catch((e: unknown) => e)) as ApiError;

afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  it("gives the page the rest of a refusal: the server's own body", async () => {
    const body = { ok: false, error: "บัญชีนี้ยังมียอดค้าง", changed: false, bills: [{ id: "1", title: "ข้าวมันไก่" }] };
    answer(JSON.stringify(body), { status: 409 });
    const e = await failure();
    expect(e.body).toEqual(body);
  });

  it("gives the body of a refusal that came with status 200", async () => {
    answer(JSON.stringify({ ok: false, message: "ใช้ไม่ได้" }));
    const e = await failure();
    expect([e.message, e.status, e.body]).toEqual(["ใช้ไม่ได้", 200, { ok: false, message: "ใช้ไม่ได้" }]);
  });

  it("has no body when the answer was not JSON, or never came", async () => {
    answer("<html>", { status: 504 });
    const gateway = await failure();
    expect([gateway.status, gateway.body]).toEqual([504, null]);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    const offline = await failure();
    expect([offline.status, offline.body]).toEqual([0, null]);
  });

  it("is otherwise as before: an Error with the Thai text and the status", async () => {
    answer(JSON.stringify({ ok: false, error: "บิลนี้เปิดแล้ว" }), { status: 409 });
    const e = await failure();
    expect(e).toBeInstanceOf(ApiError);
    expect([e.name, e.message, e.status, errorText(e)]).toEqual(["ApiError", "บิลนี้เปิดแล้ว", 409, "บิลนี้เปิดแล้ว"]);
    answer(JSON.stringify({ ok: true, n: 1 }));
    expect(await api("/api/x")).toEqual({ ok: true, n: 1 });
  });
});
