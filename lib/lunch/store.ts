// What "กินไหนดี" (#20) reads and keeps on the server: the person's own shops,
// and what the bills they are on say of each shop. Never a position.
import { cleanPlaceName, googleMapsUrl } from "@/lib/lunch/place";
import type { Shop, ShopStats } from "@/lib/lunch/pick";
import { addSatang, fromSatang, toSatang } from "@/lib/money";
import Bill from "@/models/bill";
import LunchPlace, { type ILunchPlace } from "@/models/lunchPlace";
import User from "@/models/user";
import { whoseTurn, type Turn } from "@/lib/lunch/turn";
import { isObjectIdString } from "@/lib/validation";

export const MOST_OWN_PLACES = 50;
/** A shop with a bill this recent is "just visited". */
export const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

export type LunchView = {
  places: Shop[];
  /** By the shop's key. */
  stats: Record<string, ShopStats>;
  /** The shops with a bill or a draft of the last 7 days. */
  recentKeys: string[];
};

const shopOf = (place: Pick<ILunchPlace, "_id" | "name" | "mapUrl">): Shop => ({
  key: `own:${place._id}`,
  name: place.name,
  own: true,
  ...(place.mapUrl ? { mapUrl: place.mapUrl } : {}),
});

type PlacedBill = { place?: { key?: string }; stage?: string; createdBy?: unknown; createdAt?: Date; totalPrice?: number; participants?: unknown[] };

export async function lunchFor(userId: string, now: Date = new Date()): Promise<LunchView> {
  const [places, bills] = await Promise.all([
    LunchPlace.find({ ownerId: userId }).sort({ createdAt: 1 }).lean<ILunchPlace[]>(),
    // Only bills the reader is on: nothing is learnt of anybody else's meals.
    Bill.find({ "place.key": { $exists: true }, "participants.userId": userId })
      .select("place.key stage createdBy createdAt totalPrice participants._id")
      .lean<PlacedBill[]>(),
  ]);

  const byShop = new Map<string, { visits: number; perPerson: number[]; lastAt: number }>();
  const recent = new Set<string>();
  for (const bill of bills) {
    const key = bill.place?.key;
    const at = new Date(bill.createdAt ?? 0).getTime();
    if (!key) continue;
    const draft = bill.stage === "draft";
    // Somebody else's draft is their plan, hidden from the people on it until it is opened.
    if (draft && String(bill.createdBy) !== userId) continue;
    if (now.getTime() - at <= RECENT_MS) recent.add(key);
    // A draft is a plan; what a meal cost is known once the bill is opened.
    if (draft) continue;
    const shop = byShop.get(key) ?? { visits: 0, perPerson: [], lastAt: 0 };
    shop.visits += 1;
    shop.perPerson.push(toSatang(Number(bill.totalPrice) || 0) / Math.max(1, bill.participants?.length ?? 1));
    shop.lastAt = Math.max(shop.lastAt, at);
    byShop.set(key, shop);
  }
  const stats = Object.fromEntries(
    [...byShop].map(([key, shop]): [string, ShopStats] => [
      key,
      { visits: shop.visits, perPerson: fromSatang(Math.round(addSatang(...shop.perPerson.map(Math.round)) / shop.visits)), lastAt: new Date(shop.lastAt).toISOString() },
    ]),
  );
  return { places: places.map(shopOf), stats, recentKeys: [...recent] };
}

export type Refused = { ok: false; status: number; error: string };

/** Adds a shop to the person's own list. A link is kept only when it is a Google Maps address. */
export async function addPlace(userId: string, body: { name?: unknown; mapUrl?: unknown } | null): Promise<{ ok: true; place: Shop } | Refused> {
  const name = cleanPlaceName(body?.name);
  if (!name) return { ok: false, status: 400, error: "กรุณาใส่ชื่อร้าน" };
  const given = typeof body?.mapUrl === "string" ? body.mapUrl.trim() : "";
  const mapUrl = googleMapsUrl(given);
  if (given && !mapUrl) return { ok: false, status: 400, error: "ลิงก์นี้ไม่ใช่ลิงก์ Google Maps ลบออกหรือวางลิงก์จากปุ่มแชร์ของ Google Maps" };
  const full: Refused = { ok: false, status: 409, error: `เพิ่มร้านของเราได้ไม่เกิน ${MOST_OWN_PLACES} ร้าน เอาร้านที่ไม่ไปแล้วออกก่อน` };
  const count = () => LunchPlace.countDocuments({ ownerId: userId });
  if ((await count()) >= MOST_OWN_PLACES) return full;
  const made = await LunchPlace.create({ ownerId: userId, name, mapUrl });
  // Requests sent together all saw room: counted again, the ones over the limit take theirs back.
  if ((await count()) > MOST_OWN_PLACES) {
    await LunchPlace.deleteOne({ _id: made._id });
    return full;
  }
  return { ok: true, place: shopOf(made) };
}

/** Takes one of the person's own shops off the list. Bills that were there keep its name. */
export const removePlace = async (userId: string, placeId: string): Promise<boolean> =>
  (await LunchPlace.deleteOne({ _id: placeId, ownerId: userId })).deletedCount === 1;

export type TurnView = (Turn & { names: Record<string, string> }) | null;
/** The most people a spin is for. */
export const MOST_PEOPLE = 20;

/**
 * Whose turn it is to pay among the reader and `withIds`, from the opened bills
 * that hold exactly this group. Every such bill has the reader on it, so nothing
 * is said of anybody's bills but the reader's own; names come only with a turn.
 */
export async function turnFor(userId: string, withIds: string[]): Promise<TurnView> {
  const group = [...new Set([userId, ...withIds.filter(isObjectIdString)])];
  // More people than a spin takes: an answer for some of them would be for another group.
  if (group.length < 2 || group.length > MOST_PEOPLE + 1) return null;
  const bills = await Bill.find({ stage: "active", "participants.userId": { $all: group } })
    .select("createdBy createdAt publishedAt participants.userId")
    .lean<Array<{ createdBy?: unknown; createdAt?: Date; publishedAt?: Date; participants?: Array<{ userId?: unknown }> }>>();
  const turn = whoseTurn(
    group,
    bills.map((bill) => ({
      ownerId: String(bill.createdBy),
      // A Guest has no account and no turn: the accounts are the group.
      userIds: (bill.participants ?? []).filter((p) => p.userId).map((p) => String(p.userId)),
      at: new Date(bill.publishedAt ?? bill.createdAt ?? 0).getTime(),
    })),
  );
  if (!turn) return null;
  const accounts = await User.find({ _id: { $in: group } }).select("name").lean();
  return { ...turn, names: Object.fromEntries(accounts.map((account) => [String(account._id), account.name])) };
}
