import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

const PRODUCTION = "mongodb://production.example/smartbill";
const PREVIEW = "mongodb://preview.example/smartbill";

describe("which database the app connects to", () => {
  const connect = vi.spyOn(mongoose, "connect");
  beforeEach(() => {
    vi.resetModules();
    connect.mockReset().mockResolvedValue(mongoose);
    vi.stubEnv("MONGODB_URI", PRODUCTION);
    vi.stubEnv("PREVIEW_MONGODB_URI", "");
  });
  afterEach(() => vi.unstubAllEnvs());
  const open = async () => {
    vi.doMock("mongoose", () => ({ default: mongoose }));
    await (await import("./mongodb")).connectMongoDB();
  };

  it.each(["production", "development", undefined])("MONGODB_URI with VERCEL_ENV=%s", async (env) => {
    vi.stubEnv("VERCEL_ENV", env);
    await open();
    expect(connect).toHaveBeenCalledExactlyOnceWith(PRODUCTION);
  });

  // Vercel gives a preview the production address too: it may never be used there.
  it("a preview without a database of its own connects to none", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(open()).rejects.toThrow("PREVIEW_MONGODB_URI");
    expect(connect).not.toHaveBeenCalled();
  });

  it("a preview uses its own database", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("PREVIEW_MONGODB_URI", PREVIEW);
    await open();
    expect(connect).toHaveBeenCalledExactlyOnceWith(PREVIEW);
  });
});
