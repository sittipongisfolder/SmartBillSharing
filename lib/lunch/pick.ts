// "กินไหนดี" (#20): from the shops around and the person's own to the one that is picked.
import type { BillPlace } from "@/lib/lunch/place";

export type Point = { lat: number; lon: number };
export type Shop = BillPlace & {
  /** "ก๋วยเตี๋ยว", "คาเฟ่": what the map says it is. */
  kind?: string;
  /** One of the person's own shops. */
  own?: boolean;
  /** From the point searched around. An own shop has none: it is always in the pool. */
  distanceM?: number;
};
/** What earlier bills the reader is on say of a shop. */
export type ShopStats = { visits: number; perPerson: number; lastAt: string };

/** How far to look, in metres: the first is a walk. */
export const DISTANCES = [500, 1000, 3000] as const;
export type Distance = (typeof DISTANCES)[number];
/** A dense centre holds thousands of shops within 3 km; more than this is no better to draw from. */
const MOST_SHOPS = 400;

const EARTH_M = 6_371_000;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Metres between two points, as the crow flies. */
export function distanceM(a: Point, b: Point): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return Math.round(2 * EARTH_M * Math.asin(Math.sqrt(h)));
}

/** The Overpass question for the places to eat around a point. Only named ones: a shop without a name cannot be told to friends. */
export function overpassQuery(point: Point, radiusM: Distance): string {
  const around = `around:${radiusM},${point.lat.toFixed(5)},${point.lon.toFixed(5)}`;
  return `[out:json][timeout:25];nwr(${around})[amenity~"^(restaurant|fast_food|food_court|cafe)$"][name];out center ${MOST_SHOPS};`;
}

const BY_CUISINE: Record<string, string> = {
  thai: "อาหารไทย",
  noodle: "ก๋วยเตี๋ยว",
  noodles: "ก๋วยเตี๋ยว",
  japanese: "อาหารญี่ปุ่น",
  sushi: "ซูชิ",
  ramen: "ราเมง",
  korean: "อาหารเกาหลี",
  chinese: "อาหารจีน",
  vietnamese: "อาหารเวียดนาม",
  indian: "อาหารอินเดีย",
  italian: "อาหารอิตาเลียน",
  pizza: "พิซซ่า",
  burger: "เบอร์เกอร์",
  chicken: "ไก่",
  seafood: "ซีฟู้ด",
  steak_house: "สเต๊ก",
  barbecue: "ปิ้งย่าง",
  hotpot: "ชาบู หม้อไฟ",
  coffee_shop: "กาแฟ",
  bubble_tea: "ชานม",
  dessert: "ของหวาน",
  vegetarian: "มังสวิรัติ",
};
const BY_AMENITY: Record<string, string> = { restaurant: "ร้านอาหาร", fast_food: "ฟาสต์ฟู้ด", food_court: "ศูนย์อาหาร", cafe: "คาเฟ่" };

type Element = { type?: unknown; id?: unknown; lat?: unknown; lon?: unknown; center?: { lat?: unknown; lon?: unknown } | null; tags?: Record<string, unknown> | null };
const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** The shops in an Overpass answer, the nearest first. Whatever is not a named place with a position is left out. */
export function shopsFromOverpass(answer: unknown, origin: Point): Shop[] {
  const elements = (answer as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(elements)) return [];
  const shops = new Map<string, Shop>();
  for (const element of elements as Element[]) {
    const type = text(element?.type);
    const position = type === "node" ? element : element?.center;
    const name = (text(element?.tags?.["name:th"]) || text(element?.tags?.name)).slice(0, 80);
    if (!["node", "way", "relation"].includes(type) || !Number.isSafeInteger(element.id) || !name) continue;
    if (typeof position?.lat !== "number" || typeof position?.lon !== "number") continue;
    const cuisine = text(element.tags?.cuisine).split(";")[0].trim().toLowerCase();
    const kind = BY_CUISINE[cuisine] ?? BY_AMENITY[text(element.tags?.amenity)];
    const key = `osm:${type}/${element.id}`;
    const { lat, lon } = position;
    shops.set(key, { key, name, lat, lon, ...(kind ? { kind } : {}), distanceM: distanceM(origin, { lat, lon }) });
  }
  return [...shops.values()].sort((a, b) => a.distanceM! - b.distanceM! || a.key.localeCompare(b.key));
}

export type Pool = {
  /** What is spun from. */
  pool: Shop[];
  /** In reach, but left out because a bill of the last days was there. */
  skipped: Shop[];
};

/** The shops in reach and the person's own, without those taken out of this round and, when asked, those just visited. */
export function poolOf(args: { nearby: Shop[]; own: Shop[]; maxM: number; skipRecent: boolean; recentKeys: Iterable<string>; removedKeys?: Iterable<string> }): Pool {
  const recent = new Set(args.skipRecent ? args.recentKeys : []);
  const removed = new Set(args.removedKeys ?? []);
  const inReach = [...args.own, ...args.nearby.filter((shop) => (shop.distanceM ?? 0) <= args.maxM)].filter((shop) => !removed.has(shop.key));
  return { pool: inReach.filter((shop) => !recent.has(shop.key)), skipped: inReach.filter((shop) => recent.has(shop.key)) };
}

/** One of the pool, each as likely as the next; null from an empty pool. */
export function pickOne<T>(pool: T[], random: () => number = Math.random): T | null {
  return pool.length === 0 ? null : pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}

/** Up to `most` shops of the pool, drawn at random, each once: the short list of a shared round. */
export function drawSome<T>(pool: T[], most: number, random: () => number = Math.random): T[] {
  const left = [...pool];
  const drawn: T[] = [];
  while (drawn.length < most && left.length > 0) drawn.push(...left.splice(Math.min(left.length - 1, Math.floor(random() * left.length)), 1));
  return drawn;
}

/** "350 ม." or "1.2 กม.". */
export function distanceText(metres: number): string {
  const tens = Math.max(10, Math.round(metres / 10) * 10);
  return tens < 1000 ? `${tens} ม.` : `${Number((metres / 1000).toFixed(1))} กม.`;
}

/** The walk, for what is near enough to walk: "เดินราว 5 นาที". */
export function walkText(metres: number): string {
  return metres <= 1500 ? `เดินราว ${Math.max(1, Math.round(metres / 80))} นาที` : "";
}

/** "เคยไป 3 ครั้ง · เฉลี่ยคนละ 180". */
export function statsText(stats: ShopStats | undefined): string {
  return stats ? `เคยไป ${stats.visits} ครั้ง · เฉลี่ยคนละ ${Math.round(stats.perPerson).toLocaleString("en-US")}` : "ยังไม่เคยมีบิลที่ร้านนี้";
}
