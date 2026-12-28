// A saved draft as the home page lists it (#133).

/** One row of GET /api/bills/draft. */
export type DraftSummary = {
  _id: string;
  title: string;
  totalPrice: number;
  people: number;
  waitingGuests: number;
  /** Somebody on it deleted their account: it cannot become a bill until they are taken off. */
  hasDeleted: boolean;
  expiresAt: string | null;
  /** The shop's name, when the draft came from a spin of "กินไหนดี": it waits for the receipt. */
  shop: string | null;
};

const HOUR_MS = 60 * 60 * 1000;

/** "หมดอายุใน 5 ชั่วโมง": whole hours, rounded down, so it never promises more than is left. */
export function expiryText(expiresAt: string | null, now: Date = new Date()): string {
  const left = expiresAt ? new Date(expiresAt).getTime() - now.getTime() : NaN;
  if (Number.isNaN(left)) return "";
  const hours = Math.floor(left / HOUR_MS);
  return hours >= 1 ? `หมดอายุใน ${hours} ชั่วโมง` : "หมดอายุในไม่ถึง 1 ชั่วโมง";
}

/** What the draft waits for, else how many people are on it. */
export function draftState({ hasDeleted, waitingGuests, people }: Pick<DraftSummary, "hasDeleted" | "waitingGuests" | "people">): string {
  if (hasDeleted) return "มีคนที่ลบบัญชีไปแล้ว ต้องนำออกก่อนจึงเปิดบิลได้";
  if (waitingGuests > 0) return `รอ Guest เข้าร่วม ${waitingGuests} คน`;
  return people > 1 ? `ร่วมบิล ${people} คน` : "ยังไม่ได้เลือกคนร่วมบิล";
}
