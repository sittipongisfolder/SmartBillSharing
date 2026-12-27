import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serviceConfig } from "@/lib/serviceConfig";

const ALL = [
  "SLIPOK_BRANCH_ID", "SLIPOK_API_KEY",
  "OPENTYPHOON_API_KEY", "TYPHOON_API_KEY", "TYPHOON_OCR_API_KEY",
  "LINE_CHANNEL_ACCESS_TOKEN",
  "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET",
  "CRON_SECRET",
];
const NONE = { slipok: false, typhoon: false, line: false, cloudinary: false, "daily-cron": false };

beforeEach(() => ALL.forEach((name) => vi.stubEnv(name, undefined)));
afterEach(() => vi.unstubAllEnvs());

describe("serviceConfig", () => {
  it("nothing set: nothing is configured", () => expect(serviceConfig()).toEqual(NONE));

  // The same names, and the same "all of them" or "any of them", as the code that makes the call.
  it.each<[string, string[]]>([
    ["slipok", ["SLIPOK_BRANCH_ID", "SLIPOK_API_KEY"]],
    ["typhoon", ["OPENTYPHOON_API_KEY"]],
    ["typhoon", ["TYPHOON_API_KEY"]],
    ["typhoon", ["TYPHOON_OCR_API_KEY"]],
    ["line", ["LINE_CHANNEL_ACCESS_TOKEN"]],
    ["cloudinary", ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]],
    ["daily-cron", ["CRON_SECRET"]],
  ])("%s needs %j", (service, names) => {
    names.forEach((name) => vi.stubEnv(name, "x"));
    expect(serviceConfig()).toEqual({ ...NONE, [service]: true });
    for (const name of names) {
      vi.stubEnv(name, "");
      expect(serviceConfig(), `${name} empty`).toEqual(NONE);
      vi.stubEnv(name, "x");
    }
  });
});
