// A shared round of "กินไหนดี" (#177, #179): the maker's short list, one strike per
// person, the spins. No transactions: every change is one conditional update on
// the version the rule was checked against, so two people cannot strike the last
// two shops at once.
import { randomInt } from "node:crypto";
import mongoose from "mongoose";
import { addableUserIds, goneMeanwhile } from "@/lib/billParticipants";
import { claimUpTo } from "@/lib/lineBudget";
import { cleanPlace } from "@/lib/lunch/place";
import { sendLunchNotice } from "@/lib/notify";
import { isObjectIdString } from "@/lib/validation";
import LunchRound, { type ILunchRound, type RoundShop } from "@/models/lunchRound";
import Notification from "@/models/notification";
import User from "@/models/user";

export const ROUND_SHOPS = 8;
export const ROUND_PEOPLE = 20;
/** Rounds one person may have open at once. */
export const ROUND_LIMIT = 5;
export const ROUND_MS = 24 * 60 * 60 * 1000;
/** Rounds one person may make in a day: each one tells the friends on it. */
export const ROUNDS_A_DAY = 20;

export type Refused = { ok: false; status: number; error: string };
const refused = (status: number, error: string): Refused => ({ ok: false, status, error });
const NO_ROUND = refused(404, "ไม่พบรอบนี้ อาจหมดเวลาแล้ว (รอบหนึ่งอยู่ได้ 24 ชั่วโมง)");
const MOVED = refused(409, "รอบนี้เพิ่งเปลี่ยน กรุณาลองอีกครั้ง");
const SPUN = refused(409, "รอบนี้สุ่มไปแล้ว ตัดร้านเพิ่มไม่ได้");

export type RoundView = {
  _id: string;
  mine: boolean;
  meId: string;
  makerName: string;
  people: Array<{ userId: string; name: string }>;
  shops: Array<RoundShop & { struckBy: string[] }>;
  myStrike: string | null;
  /** The shops the spins gave, the newest last. */
  results: string[];
  expiresAt: string;
};
export type RoundSummary = { _id: string; mine: boolean; makerName: string; shops: number; struck: number; result: string | null; expiresAt: string };

/** What a request says of a shop for a round, as it may be stored. */
function cleanShop(raw: unknown): RoundShop | null {
  const place = cleanPlace(raw);
  if (!place) return null;
  const given = raw as { kind?: unknown };
  // Never a distance: a few of them, beside the shops' positions, are the maker's own position.
  return {
    ...place,
    ...(typeof given.kind === "string" && given.kind.trim() ? { kind: given.kind.trim().slice(0, 40) } : {}),
    ...(place.key.startsWith("own:") ? { own: true } : {}),
  };
}

const live = (now: Date) => ({ expiresAt: { $gt: now } });
const struckKeys = (round: Pick<ILunchRound, "strikes">) => new Set(round.strikes.map((s) => s.key));

/** The round, for a person on it, while it lives. */
export async function roundFor(roundId: string, userId: string, now: Date = new Date()): Promise<ILunchRound | null> {
  if (!isObjectIdString(roundId)) return null;
  return LunchRound.findOne({ _id: roundId, people: userId, ...live(now) }).lean<ILunchRound>();
}

export async function viewRound(round: ILunchRound, userId: string): Promise<RoundView> {
  const accounts = await User.find({ _id: { $in: round.people } }).select("name").lean();
  const names = new Map(accounts.map((account) => [String(account._id), account.name]));
  return {
    _id: String(round._id),
    mine: String(round.makerId) === userId,
    meId: userId,
    makerName: names.get(String(round.makerId)) ?? "",
    people: round.people.map((id) => ({ userId: String(id), name: names.get(String(id)) ?? "" })),
    shops: round.shops.map((shop) => ({ ...shop, struckBy: round.strikes.filter((s) => s.key === shop.key).map((s) => String(s.userId)) })),
    myStrike: round.strikes.find((s) => String(s.userId) === userId)?.key ?? null,
    results: round.results,
    expiresAt: round.expiresAt.toISOString(),
  };
}

/** The living rounds a person is on, the newest first. */
export async function roundsOf(userId: string, now: Date = new Date()): Promise<RoundSummary[]> {
  const rounds = await LunchRound.find({ people: userId, ...live(now) }).sort({ createdAt: -1 }).limit(20).lean<ILunchRound[]>();
  const makers = await User.find({ _id: { $in: rounds.map((r) => r.makerId) } }).select("name").lean();
  const names = new Map(makers.map((account) => [String(account._id), account.name]));
  return rounds.map((round) => ({
    _id: String(round._id),
    mine: String(round.makerId) === userId,
    makerName: names.get(String(round.makerId)) ?? "",
    shops: round.shops.length,
    struck: struckKeys(round).size,
    result: round.shops.find((shop) => shop.key === round.results.at(-1))?.name ?? null,
    expiresAt: round.expiresAt.toISOString(),
  }));
}

export async function createRound(makerId: string, makerName: string, body: { people?: unknown; shops?: unknown } | null, now: Date = new Date()): Promise<{ ok: true; roundId: string } | Refused> {
  const asked = Array.isArray(body?.people) ? body.people.filter((id): id is string => typeof id === "string" && isObjectIdString(id) && id !== makerId) : [];
  const others = [...new Set(asked)];
  if (others.length === 0) return refused(400, "เลือกเพื่อนอย่างน้อย 1 คนก่อนชวนตัดร้าน");
  if (others.length > ROUND_PEOPLE) return refused(400, `ชวนได้ไม่เกิน ${ROUND_PEOPLE} คน`);
  const addable = await addableUserIds(makerId, others);
  if (others.some((id) => !addable.has(id))) return refused(400, "ชวนได้เฉพาะเพื่อนของคุณ");

  const given = Array.isArray(body?.shops) ? body.shops.slice(0, 50).map(cleanShop).filter((shop): shop is RoundShop => shop !== null) : [];
  const shops = [...new Map(given.map((shop) => [shop.key, shop])).values()];
  if (shops.length < 2) return refused(400, "ต้องมีอย่างน้อย 2 ร้านในรอบ");
  if (shops.length > ROUND_SHOPS) return refused(400, `รอบหนึ่งมีได้ไม่เกิน ${ROUND_SHOPS} ร้าน`);

  const open = () => LunchRound.countDocuments({ makerId, ...live(now) });
  const full = refused(409, `เปิดรอบพร้อมกันได้ไม่เกิน ${ROUND_LIMIT} รอบ ลบรอบเก่าก่อน`);
  if ((await open()) >= ROUND_LIMIT) return full;
  // Counted per day, whatever was deleted since: making and deleting rounds is no way to fill a friend's bell.
  const day = now.toISOString().slice(0, 10);
  if (!(await claimUpTo(`lunch-rounds:${makerId}:${day}`, ROUNDS_A_DAY, new Date(now.getTime() + 2 * ROUND_MS)))) {
    return refused(429, `วันนี้ชวนตัดร้านครบ ${ROUNDS_A_DAY} รอบแล้ว ลองใหม่พรุ่งนี้`);
  }
  const round = await LunchRound.create({ makerId, people: [makerId, ...others], shops, expiresAt: new Date(now.getTime() + ROUND_MS) });
  // Requests sent together all saw room: counted again, the ones over the limit take theirs back.
  if ((await open()) > ROUND_LIMIT) {
    await LunchRound.deleteOne({ _id: round._id });
    return full;
  }
  // An account erased while this was written is on no round.
  const gone = await goneMeanwhile(makerId, others);
  if (gone) {
    await LunchRound.deleteOne({ _id: round._id });
    return refused(gone.status, gone.error);
  }
  const roundId = String(round._id);
  for (const userId of others) {
    await sendLunchNotice({ roundId, userId, title: "ชวนเลือกร้าน", message: `${makerName} ชวนตัดร้านที่ไม่อยากไป ก่อนสุ่มว่ากินไหนดี` });
  }
  return { ok: true, roundId };
}

/** One conditional write on the version that was read; false when the round moved meanwhile. */
async function change(round: ILunchRound, update: mongoose.UpdateQuery<ILunchRound>, now: Date): Promise<boolean> {
  const written = await LunchRound.updateOne({ _id: round._id, __v: round.__v, ...live(now) }, { ...update, $inc: { __v: 1 } });
  return written.modifiedCount === 1;
}

export async function strike(roundId: string, userId: string, key: unknown, now: Date = new Date()): Promise<{ ok: true } | Refused> {
  const round = await roundFor(roundId, userId, now);
  if (!round) return NO_ROUND;
  if (round.results.length > 0) return SPUN;
  if (typeof key !== "string" || !round.shops.some((shop) => shop.key === key)) return refused(400, "ไม่มีร้านนี้ในรอบ");
  if (round.strikes.some((s) => String(s.userId) === userId)) return refused(409, "คุณตัดไปแล้ว 1 ร้าน เปลี่ยนใจให้เอาที่ตัดกลับก่อน");
  const struck = struckKeys(round);
  // Somebody has to be left to go to.
  if (!struck.has(key) && struck.size >= round.shops.length - 1) return refused(409, "เหลือร้านสุดท้ายแล้ว ตัดไม่ได้");
  return (await change(round, { $push: { strikes: { userId: new mongoose.Types.ObjectId(userId), key } } }, now)) ? { ok: true } : MOVED;
}

export async function unstrike(roundId: string, userId: string, now: Date = new Date()): Promise<{ ok: true } | Refused> {
  const round = await roundFor(roundId, userId, now);
  if (!round) return NO_ROUND;
  if (round.results.length > 0) return SPUN;
  if (!round.strikes.some((s) => String(s.userId) === userId)) return { ok: true };
  return (await change(round, { $pull: { strikes: { userId: new mongoose.Types.ObjectId(userId) } } }, now)) ? { ok: true } : MOVED;
}

/** The maker's spin: a shop nobody struck, and not one that came up before until all of them have. */
export async function spin(roundId: string, makerId: string, pick: (n: number) => number = randomInt, now: Date = new Date()): Promise<{ ok: true; key: string } | Refused> {
  const round = await roundFor(roundId, makerId, now);
  if (!round) return NO_ROUND;
  if (String(round.makerId) !== makerId) return refused(403, "เฉพาะคนที่เปิดรอบเท่านั้นที่กดสุ่มได้");
  const struck = struckKeys(round);
  const left = round.shops.filter((shop) => !struck.has(shop.key)).map((shop) => shop.key);
  const fresh = left.filter((key) => !round.results.includes(key));
  const last = round.results.at(-1);
  const from = fresh.length > 0 ? fresh : left.filter((key) => key !== last);
  if (from.length === 0) return refused(409, "เหลือร้านเดียวแล้ว สุ่มใหม่ไม่ได้");
  const key = from[pick(from.length)];
  if (!(await change(round, { $push: { results: key } }, now))) return MOVED;
  if (round.results.length === 0) {
    // Without the shop's name: a notice has no end, the round and its shops have 24 hours.
    for (const person of round.people.map(String).filter((id) => id !== makerId)) {
      await sendLunchNotice({ roundId, userId: person, title: "ได้ร้านแล้ว", message: "รอบที่คุณร่วมตัดร้านสุ่มได้ร้านแล้ว เปิดดูได้เลย" });
    }
  }
  return { ok: true, key };
}

/** The notices that lead to these rounds: they go when the maker takes the round away. */
export const dropRoundNotices = (roundIds: string[]) =>
  Notification.deleteMany({ type: "LUNCH_ROUND", href: { $in: roundIds.map((id) => `/lunch/rounds/${id}`) } });

export async function deleteRound(roundId: string, makerId: string): Promise<boolean> {
  if (!isObjectIdString(roundId)) return false;
  if ((await LunchRound.deleteOne({ _id: roundId, makerId })).deletedCount !== 1) return false;
  await dropRoundNotices([roundId]).catch((error) => console.error("Round notices not removed:", error instanceof Error ? error.name : "unknown"));
  return true;
}
