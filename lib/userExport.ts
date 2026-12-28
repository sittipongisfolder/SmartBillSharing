// The copy of one person's data that an Admin downloads and hands to them
// (D15 of issue #11). A pure function over loaded rows, and an allow-list: a
// field is in the file only when it is named here, so a field added to a model
// later stays out until someone decides otherwise.

import { idOf } from "@/lib/billAccess";
import { computeBillStatus, isParticipantPaid } from "@/lib/billStatus";

type Id = unknown;
type When = Date | null;

type ParticipantRow = {
  userId?: Id;
  name?: string;
  amount?: number;
  paymentStatus?: string;
  paidAt?: When;
  slipInfo?: { reference?: string; imageUrl?: string; checkedAt?: When } | null;
};

type BillRow = {
  _id: Id;
  title?: string;
  description?: string;
  stage?: string;
  billStatus?: string;
  totalPrice?: number;
  splitType?: string;
  createdAt?: When;
  publishedAt?: When;
  receiptImageUrl?: string;
  createdBy?: Id;
  tripId?: Id;
  items?: Array<{ items?: string; qty?: number; unitPrice?: number; price?: number; splitMode?: string }>;
  participants?: ParticipantRow[];
};

/** The rows the file is built from. Optional fields are missing in older rows. */
export type UserExportRows = {
  user: {
    _id: Id;
    name: string;
    email: string;
    role?: string;
    createdAt?: When;
    updatedAt?: When;
    disabledAt?: When;
    passwordChangedAt?: When;
    bank?: string;
    bankAccountNumber?: string;
    bankAccountName?: string;
    promptPayPhone?: string;
    line?: { userId?: string | null; linkedAt?: When };
    lineNotifyEnabled?: boolean;
  };
  settings: { remindersEnabled?: boolean; dailySummaryEnabled?: boolean; dailySummaryHour?: number; enabledTypes?: string[] } | null;
  relations: Array<{ requesterId: Id; addresseeId: Id; status: string; createdAt?: When; respondedAt?: When }>;
  /** Bills the person created, drafts too. */
  created: BillRow[];
  /** The person's own shops for "กินไหนดี". */
  places: Array<{ name: string; mapUrl?: string; createdAt?: When }>;
  /** Trips the person is on. */
  trips: Array<{
    _id: Id;
    name: string;
    status: string;
    makerId: Id;
    createdAt?: When;
    summedAt?: When;
    closedAt?: When;
    transfers?: Array<{ fromId: Id; toId: Id; amount: number; status: string; paidAt?: When; slip?: { reference?: string; imageUrl?: string; checkedAt?: When } | null }>;
  }>;
  /** Bills of other people that the person is on. */
  joined: BillRow[];
  notices: Array<{ type: string; title: string; message: string; billId?: Id; isRead?: boolean; createdAt?: When }>;
  /** Rows by the person or about their account. */
  auditRows: Array<{
    action: string;
    actorId: string;
    actorEmail?: string | null;
    targetType: string;
    targetId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    meta?: Record<string, unknown> | null;
    createdAt?: When;
  }>;
  /** Display names, by account id, of the friends, of the creators of joined bills and of the other side of a Transfer. */
  names: Map<string, string>;
};

/**
 * What an audit row's `meta` may keep: facts of the action, and the six counts
 * of an export of the person's data (`friends` to `auditRows`). Left out are the
 * keys that name someone (`participant`, `name`, `email`, `owner`, `filters`).
 */
const AUDIT_META_KEYS = [
  "title",
  "total",
  "previousTotal",
  "splitType",
  "people",
  "draft",
  "stage",
  "fields",
  "amount",
  "byHand",
  "expected",
  "slipAmount",
  "receiverMatched",
  "amountMatched",
  "tooOld",
  "reason",
  "from",
  "to",
  "rows",
  // ADMIN_USER_EXPORTED.
  "friends",
  "billsCreated",
  "billsJoined",
  "slips",
  "notices",
  "auditRows",
];

const iso = (value?: When): string | null => (value ? value.toISOString() : null);

const paymentStatus = (p: ParticipantRow) => (isParticipantPaid(p.paymentStatus) ? "paid" : "unpaid");

function slipOf({ slipInfo }: ParticipantRow) {
  // The first bills stored a slip of empty texts for everyone: that is no slip.
  if (!slipInfo?.reference && !slipInfo?.imageUrl) return null;
  return { reference: slipInfo.reference ?? "", checkedAt: iso(slipInfo.checkedAt), imageUrl: slipInfo.imageUrl ?? "" };
}

function auditMeta(meta: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(AUDIT_META_KEYS.filter((key) => meta?.[key] !== undefined).map((key) => [key, meta?.[key]]));
}

const HIDDEN = "[email hidden]";

/** What registration takes for an address (app/api/register/route.ts), anywhere in a word. */
const ADDRESS_IN_WORD = /[^\s@]@[^\s@]+\.[^\s@]/;
/**
 * A word whose address is plain, so that what stands around it can stay: Thai,
 * which is written without spaces, and punctuation that wraps or ends it.
 */
const PLAIN_ADDRESS =
  /^((?:[\u0E00-\u0E7F()[\]{}<>"'“”‘’=*]|(?<=[\u0E00-\u0E7F]):)*)([A-Za-z0-9][A-Za-z0-9._%+'-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)([)\]}>"'“”‘’,;:.!?*]*|[\u0E00-\u0E7F](?:(?!\.[A-Za-z])[^@])*)$/;
/** "2@45.00", "Coke@฿45.-": one number after the "@" is a price or a time. No mail goes to such a domain. */
const UNIT_PRICE = /^[^@]+@฿?\d[\d,]*(?:\.\d+)?(?:฿|บาท|บ\.|THB|\.-|น\.|\/[\u0E00-\u0E7F]+)?[.,)\]]*$/;
/** Longer than any address with text around it: not worth a closer look. */
const LONGEST_WORD = 512;

/**
 * Hides the addresses in `text` but the person's own. It goes word by word and
 * errs on hiding: registration accepts almost any characters in an address, so
 * a word that holds one which is not plain goes whole, with the text joined to it.
 * Wrapped in punctuation or Thai text, the person's own address stays, although
 * "=ann@example.com" could also be someone else's.
 */
function hideAddresses(text: string, ownEmail: string): string {
  return text.replace(/\S+/g, (word) => {
    if (!word.includes("@") || word.toLowerCase() === ownEmail.toLowerCase()) return word;
    if (word.length > LONGEST_WORD) return word.includes(".") ? HIDDEN : word;
    if (!ADDRESS_IN_WORD.test(word) || UNIT_PRICE.test(word)) return word;
    const [, before, address, after] = PLAIN_ADDRESS.exec(word) ?? [];
    if (address === undefined) return HIDDEN;
    return address.toLowerCase() === ownEmail.toLowerCase() ? word : before + HIDDEN + after;
  });
}

/**
 * Hides every email address but the person's own, in every text of the file.
 * An address gets into a text on its own: a user name may be one, a notice
 * shows the sender's address when the name is empty, people type them. The
 * account's `email` and an `actorEmail` (the person's own, or no address at
 * all), their own name, a slip's reference and a picture's address are left as they are.
 */
const NEVER_HIDDEN = new Set(["email", "actorEmail", "reference", "imageUrl", "receiptImageUrl"]);

function hideOtherEmails<T>(file: T, ownEmail: string): T {
  return JSON.parse(JSON.stringify(file), (key, value) =>
    typeof value === "string" && !NEVER_HIDDEN.has(key) ? hideAddresses(value, ownEmail) : value,
  ) as T;
}

export function buildUserExport(rows: UserExportRows, now: Date) {
  const { user, settings, names } = rows;
  const id = idOf(user._id);
  const isMe = (p: ParticipantRow) => idOf(p.userId) === id;
  const lineLinked = Boolean(user.line?.userId);

  const file = {
    exportedAt: now.toISOString(),
    account: {
      id,
      name: user.name,
      email: user.email,
      role: user.role === "admin" ? "admin" : "user",
      createdAt: iso(user.createdAt),
      updatedAt: iso(user.updatedAt),
      suspended: Boolean(user.disabledAt),
      suspendedAt: iso(user.disabledAt),
      passwordChangedAt: iso(user.passwordChangedAt),
      bank: user.bank ?? "",
      bankAccountNumber: user.bankAccountNumber ?? "",
      bankAccountName: user.bankAccountName ?? "",
      promptPayPhone: user.promptPayPhone ?? "",
      line: { linked: lineLinked, linkedAt: lineLinked ? iso(user.line?.linkedAt) : null },
      notificationSettings: {
        line: Boolean(user.lineNotifyEnabled),
        reminders: settings?.remindersEnabled ?? null,
        dailySummary: settings?.dailySummaryEnabled ?? null,
        dailySummaryHour: settings?.dailySummaryHour ?? null,
        enabledTypes: settings?.enabledTypes ?? null,
      },
    },
    friends: rows.relations.map((r) => ({
      name: names.get(idOf(r.requesterId) === id ? idOf(r.addresseeId) : idOf(r.requesterId)) ?? null,
      status: r.status,
      requestedAt: iso(r.createdAt),
      respondedAt: iso(r.respondedAt),
    })),
    // The person typed these names and shares: it is their bill. Other people's
    // slips are not theirs.
    billsCreated: rows.created.map((b) => ({
      id: idOf(b._id),
      title: b.title ?? "",
      description: b.description ?? "",
      stage: b.stage ?? "active",
      // Settled with that trip, under `trips`: its shares are not owed beside it.
      tripId: b.tripId ? idOf(b.tripId) : null,
      status: b.billStatus ?? computeBillStatus(b.participants, b.createdBy),
      total: b.totalPrice ?? 0,
      splitType: b.splitType ?? null,
      createdAt: iso(b.createdAt),
      publishedAt: iso(b.publishedAt),
      receiptImageUrl: b.receiptImageUrl ?? "",
      items: (b.items ?? []).map((i) => ({
        name: i.items ?? "",
        quantity: i.qty ?? null,
        unitPrice: i.unitPrice ?? null,
        price: i.price ?? 0,
        splitMode: i.splitMode ?? null,
      })),
      participants: (b.participants ?? []).map((p) => ({
        name: p.name ?? "",
        share: p.amount ?? 0,
        status: paymentStatus(p),
        paidAt: iso(p.paidAt),
        ...(isMe(p) ? { slip: slipOf(p) } : {}),
      })),
    })),
    // Someone else's bill: only the person's own row of it.
    billsJoined: rows.joined.map((b) => {
      const mine = (b.participants ?? []).find(isMe) ?? {};
      return {
        id: idOf(b._id),
        title: b.title ?? "",
        total: b.totalPrice ?? 0,
        createdBy: names.get(idOf(b.createdBy)) ?? null,
        createdAt: iso(b.createdAt),
        publishedAt: iso(b.publishedAt),
        tripId: b.tripId ? idOf(b.tripId) : null,
        share: mine.amount ?? 0,
        status: paymentStatus(mine),
        paidAt: iso(mine.paidAt),
        slip: slipOf(mine),
      };
    }),
    ownShops: rows.places.map((p) => ({ name: p.name, mapUrl: p.mapUrl || null, createdAt: iso(p.createdAt) })),
    // The person's own Transfers only, and the picture of a slip only where they sent it.
    trips: rows.trips.map((t) => ({
      id: idOf(t._id),
      name: t.name,
      status: t.status === "summing" ? "open" : t.status,
      madeByThem: idOf(t.makerId) === id,
      createdAt: iso(t.createdAt),
      summedAt: iso(t.summedAt),
      closedAt: iso(t.closedAt),
      transfers: (t.transfers ?? [])
        .filter((x) => [idOf(x.fromId), idOf(x.toId)].includes(id))
        .map((x) => {
          const sent = idOf(x.fromId) === id;
          return {
            direction: sent ? "sent" : "received",
            with: names.get(sent ? idOf(x.toId) : idOf(x.fromId)) ?? null,
            amount: x.amount,
            status: x.status,
            paidAt: iso(x.paidAt),
            ...(sent ? { slip: slipOf({ slipInfo: x.slip }) } : {}),
          };
        }),
    })),
    notices: rows.notices.map((n) => ({
      type: n.type,
      title: n.title,
      message: n.message,
      billId: n.billId ? idOf(n.billId) : null,
      isRead: Boolean(n.isRead),
      createdAt: iso(n.createdAt),
    })),
    auditRows: rows.auditRows.map((r) => {
      const byMe = r.actorId === id;
      // An Admin's rows about anyone or anything but themselves, and any row of
      // theirs about another account: that they acted, not on what or why.
      const onMe = r.targetType === "user" && r.targetId === id;
      const aboutSomeoneElse = !onMe && (r.targetType === "user" || (byMe && r.action.startsWith("ADMIN_")));
      return {
        createdAt: iso(r.createdAt),
        action: r.action,
        // The system has no email, so its rows (a failed sign-in) name nobody.
        actorEmail: byMe ? user.email : r.actorId === "system" && !r.actorEmail ? null : "administrator",
        targetType: r.targetType,
        targetId: aboutSomeoneElse ? null : (r.targetId ?? null),
        // The address and browser of whoever acted: the person's own only.
        ip: byMe ? (r.ip ?? null) : null,
        userAgent: byMe ? (r.userAgent ?? null) : null,
        meta: aboutSomeoneElse ? {} : auditMeta(r.meta),
      };
    }),
  };

  const hidden = hideOtherEmails(file, user.email);
  return { ...hidden, account: { ...hidden.account, name: file.account.name } };
}

export type UserExport = ReturnType<typeof buildUserExport>;
