// The draft side of the create form, as pure functions: naming a Guest slot,
// writing the server's rows back onto the people list, and reading a refusal.
import { messageFrom } from "@/lib/client/api";
import { findDraftRowForLocalParticipant, type DraftDbParticipant } from "./draftRows";
import type { Participant } from "./types";

/** A draft is kept this long (the server's DRAFT_LIFETIME_MS; a test holds the two equal). */
export const DRAFT_LIFETIME_HOURS = 24;

export const DRAFT_EXPIRY_LINE = `บันทึกเป็นฉบับร่างแล้ว หมดอายุใน ${DRAFT_LIFETIME_HOURS} ชั่วโมง`;

const DEFAULT_TITLE = "บิลฉบับร่าง";

/** What the server calls a draft the Owner gave no title: a draft must have one. */
export function defaultDraftTitle(saved?: Date): string {
  return saved ? `${DEFAULT_TITLE} ${saved.toLocaleDateString("th-TH")}` : DEFAULT_TITLE;
}

/** Whether a stored title is that default, so the form shows none. */
export function isDefaultDraftTitle(title: string): boolean {
  return title.startsWith(DEFAULT_TITLE) && /^( \d{1,2}\/\d{1,2}\/\d{4})?$/.test(title.slice(DEFAULT_TITLE.length));
}

const isGuestLike = (p: Participant) => p.kind === "guest" || p.kind === "guest_placeholder";

/** "Guest N": one more than the highest "Guest N" on the list, so a number still on the list is never reused. */
export function nextGuestName(participants: Participant[]): string {
  let highest = 0;
  for (const p of participants) {
    const m = isGuestLike(p) ? /^Guest (\d+)$/.exec(p.name) : null;
    if (m && Number(m[1]) > highest) highest = Number(m[1]);
  }
  return `Guest ${highest + 1}`;
}

/** Guest slots nobody has joined yet. */
export function waitingGuests(participants: Participant[]): number {
  return participants.filter((p) => p.kind === "guest_placeholder").length;
}

/**
 * The people list with what the server holds for each row: its id, and for a
 * Guest who joined, the account and the name they gave. Only rows already on
 * the list are touched, so a person removed here stays removed.
 */
export function applyDraftRows(
  participants: Participant[],
  rows: DraftDbParticipant[],
  options: { idsOnly?: boolean } = {},
): Participant[] {
  if (rows.length === 0) return participants;
  return participants.map((local) => {
    // A refresh between saves: the server may still hold a row for a slot removed
    // here, so a Guest slot must take a row only by the id the server gave it.
    if (options.idsOnly && isGuestLike(local)) {
      const own = local.participantId ? rows.find((r) => String(r._id ?? "") === local.participantId) : undefined;
      return own ? merge(local, own) : local;
    }
    const matched = findDraftRowForLocalParticipant(participants, local, rows);
    return matched ? merge(local, matched) : local;
  });
}

function merge(local: Participant, matched: DraftDbParticipant): Participant {
  return {
    ...local,
    participantId: matched._id ? String(matched._id) : local.participantId,
    guestId: matched.guestId ? String(matched.guestId) : local.guestId,
    joinedAt: matched.joinedAt ?? local.joinedAt,
    kind: matched.kind ?? local.kind,
    name: String(matched.name ?? local.name),
  };
}

/** What the screen shows for a refused call, and whether "เริ่มใหม่ (เก็บรายการไว้)" is a way out. */
export type Refusal = { text: string; restartable: boolean };

/**
 * A refused draft call: the server's own sentence (its `error`, else `message`,
 * only when written in Thai), else the app's sentence for the status. The
 * draft is gone or changed under the person (404, 409): starting again with the
 * items kept is offered; any other refusal is for the person to fix.
 */
export function readRefusal(status: number, raw: string): Refusal {
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    body = null;
  }
  return { text: messageFrom(body, status), restartable: status === 404 || status === 409 };
}
