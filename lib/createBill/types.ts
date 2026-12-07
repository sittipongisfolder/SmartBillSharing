// Shapes shared by the create-bill logic. Pure data: no React, no fetch.

export type SplitType = "equal" | "percentage" | "personal";
export type ParticipantKind = "user" | "guest_placeholder" | "guest";

/** One row of the people list, as the form holds it. */
export type Participant = {
  localId: string;
  /** The server's id of the row once a draft exists. */
  participantId?: string;
  kind: ParticipantKind;
  userId?: string;
  guestId?: string;
  name: string;
  joinedAt?: string;
};

/**
 * One item card. `qty` and `price` are the text of the fields (a person may be
 * mid-typing "12."); `assignedTo` holds the localIds of the people who had it
 * (by-item only): none = the owner's, one = theirs, several = shared.
 */
export type ItemRow = {
  id: string;
  name: string;
  qty: string;
  price: string;
  assignedTo: string[];
};

/** What a percent row last took from the person: a percent or a baht amount. */
export type PercentMode = "percent" | "amount";

export type PercentEntry = {
  mode: PercentMode;
  percent: number | "";
  amount: number | "";
};

/** Everything the logic needs to know about the form. */
export type BillInput = {
  splitType: SplitType;
  title: string;
  description: string;
  items: ItemRow[];
  participants: Participant[];
  /** The total the person typed over the items sum; null = follow the items. */
  typedTotal: number | null;
  /** Percent rows by participant localId (percentage only). */
  percent: Record<string, PercentEntry>;
  /** localId of the bill's owner (by-item: who takes an unassigned item). */
  ownerKey?: string;
  receiptImageUrl?: string;
  receiptImagePublicId?: string;
};

/** One refusal: where it belongs on the form, and the sentence for the person. */
export type Problem = { field: string; message: string };

/** The most the app takes for one amount, as the server does (MAX_BILL_TOTAL). */
export const MAX_AMOUNT = 999_999.99;
