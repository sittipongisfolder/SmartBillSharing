import { describe, expect, it } from "vitest";
import { distanceM, drawSome, distanceText, overpassQuery, pickOne, poolOf, shopsFromOverpass, statsText, walkText, type Shop } from "@/lib/lunch/pick";
import { cleanPlace, googleMapsUrl, mapLinkOf } from "@/lib/lunch/place";

const ARI = { lat: 13.7797, lon: 100.5446 };

describe("an answer of the map service", () => {
  const answer = {
    elements: [
      { type: "node", id: 2, lat: 13.7827, lon: 100.5446, tags: { amenity: "restaurant", name: "Far", cuisine: "noodle;thai" } },
      { type: "node", id: 1, lat: 13.7798, lon: 100.5446, tags: { amenity: "cafe", name: "Near", "name:th": " ใกล้  บ้าน " } },
      { type: "way", id: 7, center: { lat: 13.7807, lon: 100.5446 }, tags: { amenity: "food_court", name: "Court" } },
      { type: "node", id: 3, lat: 13.78, lon: 100.54, tags: { amenity: "restaurant" } },
      { type: "way", id: 8, tags: { amenity: "restaurant", name: "No position" } },
      { type: "node", id: "9", lat: 13.78, lon: 100.54, tags: { name: "Bad id" } },
      { type: "area", id: 10, lat: 13.78, lon: 100.54, tags: { name: "Not a place" } },
      null,
    ],
  };

  it("becomes named shops with a position, the nearest first, the Thai name first", () => {
    const shops = shopsFromOverpass(answer, ARI);
    expect(shops.map((s) => [s.key, s.name, s.kind])).toEqual([
      ["osm:node/1", "ใกล้ บ้าน", "คาเฟ่"],
      ["osm:way/7", "Court", "ศูนย์อาหาร"],
      ["osm:node/2", "Far", "ก๋วยเตี๋ยว"],
    ]);
    expect(shops.map((s) => s.distanceM)).toEqual([11, 111, 334]);
  });

  it.each([null, "x", {}, { elements: "x" }])("is no shops when it is %j", (bad) => {
    expect(shopsFromOverpass(bad, ARI)).toEqual([]);
  });

  it("is asked for named places to eat around the point", () => {
    expect(overpassQuery(ARI, 500)).toBe('[out:json][timeout:25];nwr(around:500,13.77970,100.54460)[amenity~"^(restaurant|fast_food|food_court|cafe)$"][name];out center 400;');
  });
});

describe("the pool", () => {
  const shop = (key: string, distance?: number): Shop => ({ key, name: key, ...(distance === undefined ? { own: true } : { distanceM: distance }) });
  const nearby = [shop("a", 100), shop("b", 500), shop("c", 501)];
  const own = [shop("mine")];
  const pool = (over: Partial<Parameters<typeof poolOf>[0]> = {}) => {
    const { pool, skipped } = poolOf({ nearby, own, maxM: 500, skipRecent: true, recentKeys: [], ...over });
    return [pool.map((s) => s.key), skipped.map((s) => s.key)];
  };

  it("holds the shops within the distance, and the own shops whatever the distance", () => {
    expect(pool()).toEqual([["mine", "a", "b"], []]);
    expect(pool({ maxM: 3000 })[0]).toEqual(["mine", "a", "b", "c"]);
  });

  it("leaves out and names the shops just visited, while the switch is on", () => {
    expect(pool({ recentKeys: ["a", "mine", "c"] })).toEqual([["b"], ["mine", "a"]]);
    expect(pool({ recentKeys: ["a"], skipRecent: false })).toEqual([["mine", "a", "b"], []]);
  });

  it("leaves out what was taken out of this round, without naming it", () => {
    expect(pool({ removedKeys: ["b", "mine"] })).toEqual([["a"], []]);
  });

  it("gives each shop the same chance, and none from an empty pool", () => {
    expect([0, 0.33, 0.34, 0.99, 1].map((r) => pickOne(["x", "y", "z"], () => r))).toEqual(["x", "x", "y", "z", "z"]);
    expect(pickOne([])).toBeNull();
  });
});

describe("what is said of a shop", () => {
  it("is the distance, with the walk when it is one", () => {
    expect([4, 347, 999, 1000, 1240, 2950].map(distanceText)).toEqual(["10 ม.", "350 ม.", "1 กม.", "1 กม.", "1.2 กม.", "3 กม."]);
    expect([30, 350, 1500, 1501].map(walkText)).toEqual(["เดินราว 1 นาที", "เดินราว 4 นาที", "เดินราว 19 นาที", ""]);
    expect(distanceM(ARI, ARI)).toBe(0);
  });

  it("is what earlier bills say", () => {
    expect(statsText({ visits: 3, perPerson: 1180.4, lastAt: "" })).toBe("เคยไป 3 ครั้ง · เฉลี่ยคนละ 1,180");
    expect(statsText(undefined)).toBe("ยังไม่เคยมีบิลที่ร้านนี้");
  });
});

describe("the shop of a bill", () => {
  it("is stored with a known key and a name, and nothing else of what was sent", () => {
    expect(cleanPlace({ key: "osm:node/12", name: "  Krua  Pa ", lat: 13.7, lon: 100.5, admin: true })).toEqual({ key: "osm:node/12", name: "Krua Pa", lat: 13.7, lon: 100.5 });
    expect(cleanPlace({ key: `own:${"a".repeat(24)}`, name: "x".repeat(200), lat: 13.7, mapUrl: "https://maps.app.goo.gl/abc" })).toEqual({
      key: `own:${"a".repeat(24)}`,
      name: "x".repeat(80),
      mapUrl: "https://maps.app.goo.gl/abc",
    });
  });

  it.each([null, {}, { key: "osm:node/1" }, { key: "x:1", name: "A" }, { key: "osm:node/1 ", name: "A" }, { key: "own:123", name: "A" }, { key: 5, name: "A" }])("is not one: %j", (raw) => {
    expect(cleanPlace(raw)).toBeNull();
  });

  it("keeps a long Thai link, and what it stored passes again", () => {
    const stored = googleMapsUrl(`https://www.google.com/maps/place/${"ร้านข้าวมันไก่".repeat(12)}/@13.7,100.5,17z`);
    expect(stored.length).toBeGreaterThan(1500);
    expect(googleMapsUrl(stored)).toBe(stored);
    expect(googleMapsUrl(`https://www.google.com/maps/place/${"ก".repeat(300)}`)).toBe("");
    expect(googleMapsUrl(`https://www.google.com/maps/place/${"a".repeat(2001)}`)).toBe("");
  });

  it("drops a position out of range or a link that is not a map", () => {
    expect(cleanPlace({ key: "osm:way/1", name: "A", lat: 91, lon: 100, mapUrl: "https://evil.example/maps" })).toEqual({ key: "osm:way/1", name: "A" });
  });

  it.each([
    ["https://maps.app.goo.gl/AbC123", true],
    ["https://www.google.com/maps/place/x/@13.7,100.5,17z", true],
    ["https://maps.google.com/?q=13.7,100.5", true],
    ["https://goo.gl/maps/abc", true],
    ["https://maps.google.com/maps?q=13.7,100.5", true],
    ["https://google.com/maps", true],
    ["https://www.google.com/search?q=maps", false],
    // Google's redirect to any address, and paths that only begin like the map's.
    ["https://maps.google.com/url?q=https://evil.example", false],
    ["https://www.google.com/url?q=https://evil.example", false],
    ["https://goo.gl/mapsEvil", false],
    ["https://www.google.com/mapsfoo", false],
    ["https://www.google.com:8443/maps/place/x", false],
    ["http://maps.app.goo.gl/abc", false],
    ["https://maps.app.goo.gl.evil.example/abc", false],
    ["https://user@maps.google.com/", false],
    ["javascript:alert(1)", false],
    ["maps.app.goo.gl/abc", false],
  ])("takes %s as a map link: %s", (url, ok) => {
    expect(googleMapsUrl(url) !== "").toBe(ok);
  });

  it("opens the given link, else the position, else a search for the name", () => {
    expect(mapLinkOf({ name: "A", mapUrl: "https://maps.app.goo.gl/abc", lat: 1, lon: 2 })).toBe("https://maps.app.goo.gl/abc");
    expect(mapLinkOf({ name: "A", lat: 13.7, lon: 100.5 })).toBe("https://www.google.com/maps/search/?api=1&query=13.7%2C100.5");
    expect(mapLinkOf({ name: "ครัว ป้า" })).toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent("ครัว ป้า")}`);
  });
});

describe("the short list of a shared round", () => {
  it("draws each shop once, at most as many as asked, and leaves the pool as it was", () => {
    const pool = [1, 2, 3, 4, 5];
    const rolls = [0.99, 0, 0.5, 0.5, 0];
    expect(drawSome(pool, 3, () => rolls.shift()!)).toEqual([5, 1, 3]);
    expect(pool).toEqual([1, 2, 3, 4, 5]);
    expect(drawSome(pool, 8).sort()).toEqual(pool);
    expect(drawSome([], 8)).toEqual([]);
    expect(drawSome(pool, 0)).toEqual([]);
  });
});
