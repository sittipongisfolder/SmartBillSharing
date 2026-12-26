import { describe, expect, it } from "vitest";
import { createReads } from "@/lib/client/latestRead";

describe("createReads", () => {
  it("shows each answer in turn", () => {
    const reads = createReads();
    expect([reads.begin().arrived(), reads.begin().arrived(), reads.stale()]).toEqual([true, true, false]);
  });

  it("does not show an older answer over a newer one", () => {
    const reads = createReads();
    const [older, newer] = [reads.begin(), reads.begin()];
    expect([newer.arrived(), older.arrived()]).toEqual([true, false]);
  });

  it("shows the older answer when the newer read failed, and stays stale", () => {
    const reads = createReads();
    const [older, newer] = [reads.begin(), reads.begin()];
    newer.failed();
    expect([older.arrived(), reads.stale()]).toEqual([true, true]);
  });

  it("is stale after the newest read failed, until one arrives; an older failure does not count", () => {
    const reads = createReads();
    reads.begin().failed();
    expect(reads.stale()).toBe(true);
    const [older, newer] = [reads.begin(), reads.begin()];
    newer.arrived();
    older.failed();
    expect(reads.stale()).toBe(false);
  });
});
