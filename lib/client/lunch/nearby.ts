// The shops around a point, asked from the person's own browser ("กินไหนดี", #171).
//
// The public Overpass servers are not meant as an app's backend and block cloud
// addresses, so this never runs on our server, asks rarely (one question per
// point and distance, kept on the device for a month) and reads its addresses from
// one setting, to be moved to another source without touching the screens. Our
// server never sees a position; the map service gets one rounded to about 100 m.
//
// The free servers are often full (#175, measured 28 Dec 2026 from a browser on the
// live site): overpass-api.de answered 0 of 7 questions, private.coffee 4 of 12. So
// the servers are asked in order, each once per search.
import { distanceM, overpassQuery, shopsFromOverpass, type Distance, type Point, type Shop } from "@/lib/lunch/pick";

/** The servers to ask, in order: `NEXT_PUBLIC_OVERPASS_URL`, comma separated. */
export const overpassUrls = (setting: string | undefined = process.env.NEXT_PUBLIC_OVERPASS_URL): string[] => {
  const given = (setting ?? "").split(",").map((url) => url.trim()).filter((url) => url.startsWith("https://"));
  return given.length > 0 ? [...new Set(given)] : ["https://overpass.private.coffee/api/interpreter", "https://overpass-api.de/api/interpreter"];
};
const GEOCODE_URL = process.env.NEXT_PUBLIC_GEOCODE_URL || "https://nominatim.openstreetmap.org/search";

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** Answers kept at once: a person eats around a handful of points. */
const MOST_KEPT = 8;
// Per server. The slowest answer measured (#175) took 16.2 s, the fastest 1.2 s; a full server
// says so in under a second. The question itself carries [timeout:25]: after that no answer comes.
const LIMIT_MS = 25_000;
const NEAR = "lunch:near:";
const LAST = "lunch:point";

export type Where = Point & { label: string };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
type Kept = { at: number; shops: Shop[] };

/** Why there are no shops from the map. `busy`: the service asks to come back later. */
export class NearbyError extends Error {
  constructor(public readonly kind: "busy" | "failed" | "notFound" | "denied") {
    super(kind);
  }
}

/** The device's own storage, or null where it is off (private windows, some in-app browsers). */
function deviceStore(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function read<T>(store: Store | null, key: string): T | null {
  try {
    const raw = store?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(store: Store | null, key: string, value: unknown): void {
  try {
    store?.setItem(key, JSON.stringify(value));
  } catch {
    // Full or off: the next search asks again.
  }
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const nearKey = (point: Point, radius: Distance) => `${NEAR}${round3(point.lat).toFixed(3)},${round3(point.lon).toFixed(3)}:${radius}`;

/** Removes answers past their month, and the oldest beyond the few that are kept. */
function tidy(store: Store | null, now: number): void {
  if (!store) return;
  try {
    const kept: Array<[string, number]> = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key?.startsWith(NEAR)) kept.push([key, read<Kept>(store, key)?.at ?? 0]);
    }
    kept.sort((a, b) => b[1] - a[1]);
    kept.forEach(([key, at], i) => {
      if (i >= MOST_KEPT || now - at > KEEP_MS) store.removeItem(key);
    });
  } catch {
    // Nothing depends on it.
  }
}

/** The shops within `radius` of the point, the nearest first: from the device when asked before, else from the map service. */
export async function nearbyShops(
  point: Point,
  radius: Distance,
  { fetcher = fetch, store = deviceStore(), now = Date.now(), urls = overpassUrls() }: { fetcher?: typeof fetch; store?: Store | null; now?: number; urls?: string[] } = {},
): Promise<Shop[]> {
  const key = nearKey(point, radius);
  const fromHere = (shops: Shop[]) =>
    shops
      .map((shop) => ({ ...shop, distanceM: distanceM(point, { lat: shop.lat!, lon: shop.lon! }) }))
      .filter((shop) => shop.distanceM <= radius)
      .sort((a, b) => a.distanceM - b.distanceM);

  // What the device kept is read as any outside answer: one damaged entry, and the map is asked again.
  const kept = read<Kept>(store, key);
  const whole = (shop: Shop | null) => !!shop && typeof shop.key === "string" && typeof shop.name === "string" && Number.isFinite(shop.lat) && Number.isFinite(shop.lon);
  if (kept && Array.isArray(kept.shops) && kept.shops.every(whole) && now - kept.at <= KEEP_MS) return fromHere(kept.shops);

  const asked = { lat: round3(point.lat), lon: round3(point.lon) };
  let busy = false;
  for (const url of urls) {
    const answer = await askOne(url, overpassQuery(asked, radius), fetcher);
    if (answer === "busy") busy = true;
    if (typeof answer === "string") continue;
    const shops = shopsFromOverpass(answer, asked);
    // An empty answer is kept too: asking again would find the same.
    write(store, key, { at: now, shops } satisfies Kept);
    tidy(store, now);
    return fromHere(shops);
  }
  throw new NearbyError(busy ? "busy" : "failed");
}

type MapAnswer = { elements: unknown[]; remark?: unknown };

/** One server's answer to the question, or why there is none. An answer is only what the map itself said, whole. */
async function askOne(url: string, question: string, fetcher: typeof fetch): Promise<MapAnswer | "busy" | "failed"> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(question)}`,
      signal: AbortSignal.timeout(LIMIT_MS),
    });
  } catch {
    // A refusal comes without the header that lets a page read it: it looks like no network.
    return "failed";
  }
  if ([429, 503, 504].includes(res.status)) return "busy";
  if (!res.ok) return "failed";
  const body = (await res.json().catch(() => null)) as Partial<MapAnswer> | null;
  // An error page is no answer, and neither is one the server cut off before it found a shop.
  if (!body || !Array.isArray(body.elements)) return "failed";
  if (body.remark && body.elements.length === 0) return "busy";
  return { elements: body.elements };
}

/** Where this account searched last, on this device: the next person to sign in here does not get it. */
export const lastPoint = (accountId: string, store: Store | null = deviceStore()): Where | null => {
  const kept = accountId ? read<Where>(store, `${LAST}:${accountId}`) : null;
  return kept && Number.isFinite(kept.lat) && Number.isFinite(kept.lon) ? { lat: kept.lat, lon: kept.lon, label: String(kept.label ?? "").slice(0, 60) } : null;
};
export const rememberPoint = (accountId: string, where: Where, store: Store | null = deviceStore()): void => {
  if (accountId) write(store, `${LAST}:${accountId}`, where);
};

/** The device's position, asked once. */
export function locate(): Promise<Where> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new NearbyError("denied"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude, label: "ตำแหน่งของคุณ" }),
      (error) => reject(new NearbyError(error.code === error.PERMISSION_DENIED ? "denied" : "failed")),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  });
}

/** The place a typed area names. One question per press: the service forbids asking while a person types. */
export async function findArea(text: string, fetcher: typeof fetch = fetch): Promise<Where> {
  const q = text.trim().slice(0, 100);
  if (!q) throw new NearbyError("notFound");
  let res: Response;
  try {
    res = await fetcher(`${GEOCODE_URL}?format=jsonv2&limit=1&countrycodes=th&accept-language=th&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new NearbyError("failed");
  }
  if (res.status === 429) throw new NearbyError("busy");
  if (!res.ok) throw new NearbyError("failed");
  const [found] = ((await res.json().catch(() => null)) ?? []) as Array<{ lat?: string; lon?: string; name?: string; display_name?: string }>;
  const [lat, lon] = [Number(found?.lat), Number(found?.lon)];
  if (!found || !Number.isFinite(lat) || !Number.isFinite(lon)) throw new NearbyError("notFound");
  return { lat, lon, label: (found.name || found.display_name?.split(",")[0] || q).slice(0, 60) };
}

export const NEARBY_ERROR_TEXT: Record<NearbyError["kind"], string> = {
  busy: "แผนที่มีคนใช้เยอะอยู่ รอสักครู่แล้วลองอีกครั้ง ระหว่างนี้สุ่มจากร้านของเราได้",
  failed: "ดึงร้านใกล้ตัวไม่สำเร็จ ระหว่างนี้สุ่มจากร้านของเราได้",
  notFound: "หาย่านนี้ไม่เจอ ลองพิมพ์ชื่อย่าน ถนน หรือสถานที่ใกล้ ๆ",
  denied: "เครื่องนี้ไม่ให้ใช้ตำแหน่ง พิมพ์ย่านแทนได้",
};
