// Matching the rows of the people list to the rows the server holds for a draft.
// The three create pages each carried a copy of these; this is the one copy.
import type { Participant, ParticipantKind } from "./types";

/** A participant row as the draft routes answer it. */
export type DraftDbParticipant = {
  _id?: string;
  kind?: ParticipantKind;
  userId?: string;
  guestId?: string;
  name?: string;
  amount?: number;
  parts?: { rounding?: number };
  joinedAt?: string;
};

function isLocalGuestLike(p: Participant) {
  return p.kind === "guest" || p.kind === "guest_placeholder";
}

export function isDraftGuestLike(row: DraftDbParticipant) {
  return row.kind === "guest" || row.kind === "guest_placeholder" || !!row.guestId;
}

function getGuestLikeIndexFromLocalRows(rows: Participant[], localId: string) {
  return rows.filter(isLocalGuestLike).findIndex((row) => row.localId === localId);
}

/** A row that is a person: it has a name, and a user has chosen an account. */
export function isSelectableParticipant(p: Participant) {
  if (!p.name.trim()) return false;
  if (p.kind === "user") return !!p.userId;
  return p.kind === "guest_placeholder" || p.kind === "guest";
}

/**
 * The server's row for one local row: by the id the server gave it, else a user
 * by account, else a guest by its position among the guest rows (guests have no
 * account to tell them apart, and two may share a name).
 */
export function findDraftRowForLocalParticipant(
  localRows: Participant[],
  localRow: Participant,
  dbRows: DraftDbParticipant[],
): DraftDbParticipant | undefined {
  if (localRow.participantId) {
    const byId = dbRows.find((row) => String(row._id ?? "") === localRow.participantId);
    if (byId) return byId;
  }

  if (localRow.kind === "user") {
    return dbRows.find((row) => row.kind === "user" && !!localRow.userId && row.userId === localRow.userId);
  }

  const guestIndex = getGuestLikeIndexFromLocalRows(localRows, localRow.localId);
  if (guestIndex === -1) return undefined;

  return dbRows.filter(isDraftGuestLike)[guestIndex];
}
