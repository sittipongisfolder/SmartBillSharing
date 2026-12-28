// The shop a bill is for ("กินไหนดี", #20): what is stored of it, and its map link.

export type BillPlace = {
  /** "osm:node/123" for a shop of the map, "own:<id>" for one of the person's own. The same shop keeps its key. */
  key: string;
  name: string;
  lat?: number;
  lon?: number;
  /** A Google Maps address the person gave for an own shop. */
  mapUrl?: string;
};

export const PLACE_NAME_MAX = 80;
/** The longest address kept, counted as it is stored (Thai place names grow ninefold when encoded). */
const MAP_URL_MAX = 2000;
const KEY = /^(?:osm:(?:node|way|relation)\/\d{1,20}|own:[a-f0-9]{24})$/;
const MAPS_HOSTS = new Set(["maps.app.goo.gl", "goo.gl", "google.com", "www.google.com", "maps.google.com"]);

/** The address when it is one of Google Maps, else "": the link is shown to other people as a button. */
export function googleMapsUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > MAP_URL_MAX) return "";
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port || !MAPS_HOSTS.has(url.hostname)) return "";
    // Google's hosts hold much else, a redirect to any address among it ("/url"): only the map's own paths count.
    const onMaps = url.pathname === "/maps" || url.pathname.startsWith("/maps/");
    const fits = url.hostname === "maps.app.goo.gl" || onMaps || (url.hostname === "maps.google.com" && url.pathname === "/");
    // Counted as stored, so that what was kept once passes this check again.
    return fits && url.href.length <= MAP_URL_MAX ? url.href : "";
  } catch {
    return "";
  }
}

export const cleanPlaceName = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, PLACE_NAME_MAX) : "");

const coordinate = (value: unknown, max: number): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= max ? value : undefined;

/** What a request says of a shop, as it may be stored; null when it is not a shop. */
export function cleanPlace(raw: unknown): BillPlace | null {
  const given = (raw ?? {}) as Partial<Record<keyof BillPlace, unknown>>;
  const name = cleanPlaceName(given.name);
  if (typeof given.key !== "string" || !KEY.test(given.key) || !name) return null;
  const [lat, lon] = [coordinate(given.lat, 90), coordinate(given.lon, 180)];
  const mapUrl = googleMapsUrl(given.mapUrl);
  return {
    key: given.key,
    name,
    // Half a position is none.
    ...(lat !== undefined && lon !== undefined ? { lat, lon } : {}),
    ...(mapUrl ? { mapUrl } : {}),
  };
}

/** Where "เปิดแผนที่" leads: the address the person gave, else the position, else a search for the name. */
export function mapLinkOf(place: Pick<BillPlace, "name" | "lat" | "lon" | "mapUrl">): string {
  const own = googleMapsUrl(place.mapUrl);
  if (own) return own;
  const query = place.lat !== undefined && place.lon !== undefined ? `${place.lat},${place.lon}` : place.name;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}
