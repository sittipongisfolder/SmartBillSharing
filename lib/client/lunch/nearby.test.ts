import { describe, expect, it, vi } from "vitest";
import { findArea, lastPoint, nearbyShops, NearbyError, rememberPoint } from "@/lib/client/lunch/nearby";

const ARI = { lat: 13.77974, lon: 100.54463 };
const DAY = 86_400_000;

function fakeStore() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    key: (i: number) => [...items.keys()][i] ?? null,
    get length() {
      return items.size;
    },
  };
}
const answer = (elements: object[], status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ elements }), { status }));
const node = (id: number, lat: number, name = `Shop ${id}`) => ({ type: "node", id, lat, lon: ARI.lon, tags: { amenity: "restaurant", name } });

describe("shops nearby", () => {
  it("asks the map service once per point and distance, with the point rounded, and filters by the real distance", async () => {
    const store = fakeStore();
    const fetcher = answer([node(1, 13.7801), node(2, 13.7841), node(3, 13.7846)]);
    const first = await nearbyShops(ARI, 500, { fetcher, store, now: 0 });
    expect(first.map((s) => [s.key, s.distanceM])).toEqual([["osm:node/1", 40], ["osm:node/2", 485]]);

    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://overpass-api.de/api/interpreter");
    expect(decodeURIComponent(String(init!.body))).toContain("around:500,13.78000,100.54500");
    expect(decodeURIComponent(String(init!.body))).not.toContain("13.77974");

    // 60 m further north, the same point to three decimals: answered from the device.
    const again = await nearbyShops({ lat: 13.7803, lon: ARI.lon }, 500, { fetcher, store, now: 29 * DAY });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(again.map((s) => s.key)).toEqual(["osm:node/1", "osm:node/2", "osm:node/3"]);

    await nearbyShops(ARI, 1000, { fetcher, store, now: 29 * DAY });
    await nearbyShops(ARI, 500, { fetcher, store, now: 31 * DAY });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("keeps an empty answer too, and works without storage", async () => {
    const store = fakeStore();
    const fetcher = answer([]);
    expect(await nearbyShops(ARI, 500, { fetcher, store, now: 0 })).toEqual([]);
    expect(await nearbyShops(ARI, 500, { fetcher, store, now: 1 })).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await nearbyShops(ARI, 500, { fetcher: answer([node(1, 13.7801)]), store: null })).toHaveLength(1);
  });

  it("keeps the newest eight answers and drops those past a month", async () => {
    const store = fakeStore();
    for (let i = 0; i < 10; i += 1) await nearbyShops({ lat: 13 + i / 10, lon: 100 }, 500, { fetcher: answer([]), store, now: i * DAY });
    expect(store.items.size).toBe(8);
    await nearbyShops({ lat: 15, lon: 100 }, 500, { fetcher: answer([]), store, now: 36.5 * DAY });
    expect([...store.items.keys()].sort()).toEqual(["lunch:near:13.700,100.000:500", "lunch:near:13.800,100.000:500", "lunch:near:13.900,100.000:500", "lunch:near:15.000,100.000:500"]);
  });

  it.each([
    [429, "busy"],
    [504, "busy"],
    [500, "failed"],
    [403, "failed"],
  ])("says so when the service answers %i, and keeps nothing", async (status, kind) => {
    const store = fakeStore();
    await expect(nearbyShops(ARI, 500, { fetcher: answer([], status), store })).rejects.toMatchObject({ kind });
    expect(store.items.size).toBe(0);
  });

  it("says so when the service cannot be reached", async () => {
    const fetcher = vi.fn(async () => Promise.reject(new TypeError("network")));
    await expect(nearbyShops(ARI, 500, { fetcher, store: null })).rejects.toBeInstanceOf(NearbyError);
  });
});

describe("where to look", () => {
  it("asks again when what the device kept is damaged", async () => {
    const store = fakeStore();
    const fetcher = answer([node(1, 13.7801)]);
    for (const shops of [[null], [{ key: "osm:node/1", name: "x" }], "none"]) {
      store.setItem("lunch:near:13.780,100.545:500", JSON.stringify({ at: 0, shops }));
      expect(await nearbyShops(ARI, 500, { fetcher, store, now: 1 })).toHaveLength(1);
    }
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("remembers the last point on the device, per account", () => {
    const store = fakeStore();
    expect(lastPoint("ann", store)).toBeNull();
    rememberPoint("ann", { ...ARI, label: "อารีย์" }, store);
    expect(lastPoint("ann", store)).toEqual({ ...ARI, label: "อารีย์" });
    // The next account on this device starts without it.
    expect(lastPoint("bob", store)).toBeNull();
    expect(lastPoint("", store)).toBeNull();
    store.setItem("lunch:point:ann", "{broken");
    expect(lastPoint("ann", store)).toBeNull();
    store.setItem("lunch:point:ann", JSON.stringify({ lat: "13", lon: null }));
    expect(lastPoint("ann", store)).toBeNull();
  });

  it("looks a typed area up once, in Thailand", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify([{ lat: "13.78", lon: "100.54", name: "อารีย์", display_name: "อารีย์, พญาไท" }])));
    expect(await findArea("  อารีย์ ", fetcher)).toEqual({ lat: 13.78, lon: 100.54, label: "อารีย์" });
    const url = new URL(String(fetcher.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe("https://nominatim.openstreetmap.org/search");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: "อารีย์", limit: "1", countrycodes: "th", format: "jsonv2" });
  });

  it.each([
    ["nothing typed", "  ", vi.fn(), "notFound"],
    ["no such place", "zzz", vi.fn(async () => new Response("[]")), "notFound"],
    ["too many questions", "อารีย์", vi.fn(async () => new Response("", { status: 429 })), "busy"],
    ["an answer that is not a list", "อารีย์", vi.fn(async () => new Response("<html>")), "notFound"],
  ])("refuses %s", async (_what, text, fetcher, kind) => {
    await expect(findArea(text, fetcher as unknown as typeof fetch)).rejects.toMatchObject({ kind });
    if (kind === "notFound" && !text.trim()) expect(fetcher).not.toHaveBeenCalled();
  });
});
