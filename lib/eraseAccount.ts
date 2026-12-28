// Erasing a person's data at their request (GitHub issue #11). The order of the
// steps is the design. There is no transaction (MongoDB here has no replica
// set, see lib/adminGuard.ts), so each step can be repeated and a run that
// stopped half way is finished by running it again:
//
//   1. read and check: money still open, or a picture that must not or cannot
//      be destroyed, refuses, and nothing has changed;
//   2. destroy the pictures: if one fails, stop, and no row has changed;
//   3. only then change rows: picture addresses, then the audit trail (it is
//      matched by the names still on the bills), then names, then drafts;
//   4. read again: nothing of this is left. What arrived during the run is
//      removed by running 1-3 again, MAX_RUNS runs in all;
//   5. close the account, so that the person starts nothing new, and ask the
//      caller once more whether it may go (`stillAllowed`). Then 1-4 again, for
//      what they did until that moment;
//   6. friends, notices, settings, link codes, invites, and the audit trail once
//      more;
//   7. last, the tombstone in place of the account: until then the account keeps
//      its email, so an Admin can run the same deletion again;
//   8. 6 once more, for what other people wrote during it. A run on a tombstone
//      does this step too.
//
// A refusal or a failure after 5 opens the account again.

import mongoose from "mongoose";
import { idOf } from "@/lib/billAccess";
import { computeBillStatus, isParticipantPaid, isZeroShare } from "@/lib/billStatus";
import { destroyPicture, publicIdFromUrl } from "@/lib/cloudinary";
import { DELETED_USER_NAME, tombstoneOf } from "@/lib/deletedUser";
import { NO_ORIGIN, PERSONAL_META } from "@/lib/auditErasure";
import { connectMongoDB } from "@/lib/mongodb";
import { escapeRegex, isObjectIdString } from "@/lib/validation";
import AuditLog from "@/models/auditLog";
import Bill from "@/models/bill";
import EmailVerification from "@/models/emailVerification";
import FriendRelation from "@/models/friendRelation";
import Invite from "@/models/invite";
import LineLinkCode from "@/models/lineLinkCode";
import Notification from "@/models/notification";
import LunchPlace from "@/models/lunchPlace";
import LunchRound from "@/models/lunchRound";
import NotificationSettings from "@/models/notificationSettings";
import Trip, { type ITrip } from "@/models/trip";
import User from "@/models/user";

/**
 * What an erasure does with every model, by the field that ties a row to a
 * person. A model with no such field has an empty entry.
 * lib/eraseAccount.map.test.ts fails for a model, a reference to a User, or any
 * field of the User model that is not here: decide what happens to it, then add
 * it. The User entries say what tombstoneOf (lib/deletedUser.ts) stores.
 */
export const ERASE_MAP: Record<string, Record<string, string>> = {
  User: {
    _id: "keep: bills and audit rows point at it",
    createdAt: "keep",
    __v: "replace: 0",
    updatedAt: "replace: the time of the deletion",
    name: "replace: the name every deleted person has",
    email: "replace: an address made of the id, so the real one can register again",
    password: "replace: random text no password matches",
    bank: "replace: empty",
    bankAccountNumber: "replace: empty",
    bankAccountName: "remove",
    lineNotifyEnabled: "replace: false",
    role: "replace: user",
    resetPasswordToken: "replace: null",
    resetPasswordExpiresAt: "replace: null",
    passwordChangedAt: "replace: null",
    passwordChangeKeyHash: "replace: null",
    disabledAt: "replace: the time of the deletion; it ends every session",
    sessionsRevokedAt: "replace: the time of the deletion",
    deletedAt: "replace: the time of the deletion",
    emailVerifiedAt: "remove: it was about the address that is gone",
    promptPayPhone: "remove",
    "line.userId": "remove",
    "line.linkedAt": "remove",
  },
  Bill: {
    createdBy: "keep on a published bill; delete the person's drafts",
    "participants.userId": "keep the id, amount, status and slip reference; replace the name",
    "participants.slipInfo": "destroy and clear the picture: the person's own, and all on bills they created",
    "participants.slipInfo.imageUrl": "cleared with participants.slipInfo",
    "participants.slipInfo.publicId": "removed with participants.slipInfo",
    tripId: "keep",
    "place.mapUrl": "keep: the address of a map, given like the title",
    receiptImageUrl: "destroy and clear the picture on bills they created",
    receiptImagePublicId: "destroy and clear the picture on bills they created",
    "items.assignedParticipantIds": "keep: ids of participant rows, not of accounts",
  },
  AuditLog: {
    actorId: "keep the row; blank actorEmail, ip, userAgent and meta.name, meta.email, meta.reason, meta.participant",
    targetId:
      "keep the row; blank meta.name, meta.email, meta.reason, and the address when no account acted; " +
      "on rows about bills the person is on, meta.participant that is their name (not on a Guest's rows, " +
      "nor where another row of the bill has the name); meta.filters.actor that is their email or enough of it",
  },
  FriendRelation: { requesterId: "delete the row", addresseeId: "delete the row" },
  Invite: { createdBy: "keep the row; revoke it", participantId: "keep: the id of a participant row" },
  LineLinkCode: { userId: "delete the row" },
  LunchPlace: { ownerId: "delete the row", mapUrl: "deleted with the row: the address of a map" },
  // A round lives 24 hours; the person leaves the ones that are still there at once.
  LunchRound: {
    makerId: "delete the row",
    people: "remove the person from other people's rounds",
    "strikes.userId": "remove the strike from other people's rounds",
    "shops.mapUrl": "keep: the address of a map; deleted with the maker's rows",
  },
  Notification: { userId: "delete the row", fromUserId: "keep the row; remove the field" },
  NotificationSettings: { userId: "delete the row" },
  // "user:<id>" and a bank reference: nothing personal once the account is anonymous.
  SlipReference: { participantKey: "keep" },
  // Names are read from the account, so the tombstone's shows there too.
  Trip: {
    makerId: "keep: refused until nothing is open for the person",
    people: "keep",
    "transfers.fromId": "keep",
    "transfers.toId": "keep",
    "transfers.slip.imageUrl": "destroy and clear the picture on Transfers they sent or received",
    "transfers.slip.publicId": "destroy and clear the picture on Transfers they sent or received",
  },
  // Some keys hold an id or an email address as typed; MongoDB removes each row
  // when its window ends: a day at most (RATE_LIMITS in lib/rateLimit.ts), or 400
  // days for the count of reminders on one bill, which holds an account id only.
  RateLimit: { key: "keep: gone within a day, a count of reminders within 400 days" },
  // An older account's request to prove its address goes with the account.
  // A sign-up form is of somebody who has no account yet, so no erasure reaches it:
  // it goes when its link is used, or 24 hours after its last link was made,
  // 7 days after the registration at most (lib/emailVerification.ts). An account's
  // address can still have one: the row outlives a press that stopped half way,
  // and a registration sent while the link of an earlier one is pressed leaves its own.
  EmailVerification: {
    email: "delete the row for the account's address",
    userId: "delete the row",
    accountId: "goes with the row; the account it names has the same address",
  },
  // Guests' own records: they hold no account id.
  Guest: {},
  GuestAccessLink: {},
  GuestSession: {},
  // A lock: a random owner for a few seconds.
  AdminGuard: {},
  // How the last call to each outside service ended: no person.
  ServiceHealth: {},
};

/**
 * Why a run stopped. Whether that call had already destroyed a picture or
 * written a row is in the refusal's `changed`.
 */
export type EraseRefusal =
  /**
   * Someone still owes the person on a published bill, or the person owes.
   * Trying again does not help until an Admin has settled the named bills: mark
   * the share paid, or edit or delete the bill. It can also appear after rows
   * were changed, when the money arrived during the run.
   */
  | "open-money"
  /**
   * The person is on a trip that is not summed up, or has a Transfer to send or
   * receive on one (`trips` names them). Trying again helps once the trip's
   * people have settled it.
   */
  | "open-trip"
  /**
   * The named bills of other people show one of the pictures too. Trying again
   * does not help. An Admin can delete that bill, or have its row corrected in
   * the database; no screen edits a stored picture.
   */
  | "picture-shared"
  /**
   * The named bills store a picture whose id cannot be trusted: address and id
   * name different pictures, the id is outside the app's upload folders, or a
   * Cloudinary address gives no id. Or another person's bill has a Cloudinary
   * address that gives no id but holds the id of a picture to be destroyed. Trying again does not help. The row has to
   * be corrected in the database (no screen edits a stored picture), or the bill
   * deleted by an Admin, which leaves its pictures in Cloudinary.
   */
  | "picture-unclear"
  /**
   * A call to destroy a picture failed. No row was changed after that; trying
   * again is safe and can help. An Admin who sees it repeat checks Cloudinary.
   */
  | "picture-failed"
  /**
   * New data of the person kept arriving, and some is left after MAX_RUNS runs.
   * Trying again once the writes have stopped helps.
   */
  | "changed-meanwhile"
  /** `stillAllowed` said no when the account was about to go. */
  | "not-allowed";

export type EraseResult =
  /**
   * The counts are those of this call. After an earlier call that stopped half
   * way, they leave out what that call had already removed.
   */
  | { ok: true; refused?: undefined; counts: { bills: number; drafts: number; pictures: number } }
  | {
      ok?: undefined;
      refused: true;
      reason: EraseRefusal;
      /** false: this call asked for no picture to be destroyed and wrote no row. A failed destroy may still have worked. */
      changed: boolean;
      bills: Array<{ id: string; title: string }>;
      /** With open-trip: their names. */
      trips?: string[];
    };

type SlipRow = { imageUrl?: string; publicId?: string };
type BillRow = {
  _id: mongoose.Types.ObjectId;
  title?: string;
  stage?: string;
  createdBy?: unknown;
  tripId?: unknown;
  receiptImageUrl?: string;
  receiptImagePublicId?: string;
  participants?: Array<{ userId?: unknown; name?: string; amount?: number; paymentStatus?: string; slipInfo?: SlipRow }>;
};
const BILL_FIELDS =
  "title stage createdBy tripId receiptImageUrl receiptImagePublicId participants.userId participants.name participants.amount participants.paymentStatus participants.slipInfo";

/** Pictures destroyed at the same time: quicker than one by one, and few are lost when Cloudinary is down. */
const DESTROY_AT_ONCE = 5;

/** Runs of one call, when the person's data keeps arriving. */
const MAX_RUNS = 3;

/**
 * Where this app's uploads go (app/api/ocr/upload-receipt, slip-check and the
 * defaults in lib/cloudinary.ts). A stored id is text a browser sent.
 */
const UPLOAD_FOLDERS = ["smart-bill/", "smartbill/slips/"];

/** Counts of what a call has removed for certain: `bills` had the name replaced. */
export type EraseProgress = { bills: number; drafts: number; pictures: number };

/** What this call has removed so far. */
type Done = { pictures: Set<string>; drafts: number; changed: boolean; progress: EraseProgress };

const refuse = (reason: EraseRefusal, bills: BillRow[], { changed }: Done): EraseResult => ({
  refused: true,
  reason,
  changed,
  bills: [...new Set(bills)].map((b) => ({ id: String(b._id), title: b.title ?? "" })),
});

/** Old bills have no stage: they are published. */
const isDraft = (bill: BillRow) => bill.stage === "draft";

/** Whether anyone still owes the person on this bill, or the person owes on it. */
function hasOpenMoney(bill: BillRow, personId: string): boolean {
  // A trip's bill is settled with the trip: openTripsOf.
  if (isDraft(bill) || bill.tripId) return false;
  if (idOf(bill.createdBy) === personId) return computeBillStatus(bill.participants, bill.createdBy) !== "paid";
  return (bill.participants ?? []).some(
    (p) => idOf(p.userId) === personId && !isZeroShare(Number(p.amount)) && !isParticipantPaid(p.paymentStatus),
  );
}

const tripsOf = (person: mongoose.Types.ObjectId) => Trip.find({ people: person }).sort({ _id: 1 }).lean<ITrip[]>();
const transfersOf = (trip: ITrip, personId: string) => trip.transfers.filter((t) => String(t.fromId) === personId || String(t.toId) === personId);

/**
 * The trips that still need the person. Once a Transfer is confirmed the trip
 * cannot be opened again, so somebody whose own are all done owes nothing more.
 */
const openTripsOf = (trips: ITrip[], personId: string) =>
  trips.filter(
    (trip) =>
      trip.status !== "closed" &&
      !(trip.status === "summed" && trip.confirmedAt && transfersOf(trip, personId).every((t) => t.status === "paid")),
  );
const refuseTrips = (trips: ITrip[], done: Done): EraseResult => ({ ...refuse("open-trip", [], done), trips: trips.map((t) => t.name) }) as EraseResult;

/** The pictures of the person on a bill: all of them on their own bill, else only their own slip. */
function picturesOn(bill: BillRow, personId: string): SlipRow[] {
  const own = idOf(bill.createdBy) === personId;
  const slips = (bill.participants ?? []).filter((p) => own || idOf(p.userId) === personId).map((p) => p.slipInfo ?? {});
  return own ? [{ imageUrl: bill.receiptImageUrl, publicId: bill.receiptImagePublicId }, ...slips] : slips;
}

function isOnCloudinary(url: string): boolean {
  try {
    return new URL(url.trim()).hostname === "res.cloudinary.com";
  } catch {
    return false;
  }
}

/**
 * The id of a stored picture, worked out from both fields; "" when there is no
 * picture, null when the fields cannot be trusted. Nothing is guessed.
 */
function pictureId({ imageUrl, publicId }: SlipRow): string | null {
  const fromUrl = publicIdFromUrl(imageUrl);
  if (!fromUrl && imageUrl && isOnCloudinary(imageUrl)) return null;
  if (fromUrl && publicId && fromUrl !== publicId) return null;
  const id = publicId || fromUrl;
  if (id && !UPLOAD_FOLDERS.some((folder) => id.startsWith(folder))) return null;
  return id;
}

/** `%xx` decoded where it can be: a broken one stays as written. */
const decoded = (text: string) =>
  text.replace(/(%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });

/**
 * Whether a Cloudinary address that gives no id (no version, a transformation,
 * no file type) may still show one of these pictures.
 */
function mayShow(url: string | undefined, ids: string[]): boolean {
  if (!url || publicIdFromUrl(url) || !isOnCloudinary(url)) return false;
  const path = decoded(new URL(url.trim()).pathname);
  return ids.some((id) => path.includes(id));
}

const billsOf = (person: mongoose.Types.ObjectId) =>
  Bill.find({ $or: [{ createdBy: person }, { "participants.userId": person }] })
    .select(BILL_FIELDS)
    .sort({ _id: 1 })
    .lean<BillRow[]>();

/** The person's name on a bill, where it has not been replaced yet. */
const namesOn = (bill: BillRow, personId: string) =>
  (bill.participants ?? [])
    .filter((p) => idOf(p.userId) === personId && p.name !== DELETED_USER_NAME)
    .map((p) => p.name ?? "");

/** Whether a run still has something to remove from this bill. */
const holdsData = (bill: BillRow, personId: string) =>
  (isDraft(bill) && idOf(bill.createdBy) === personId) ||
  namesOn(bill, personId).length > 0 ||
  picturesOn(bill, personId).some((picture) => picture.imageUrl || picture.publicId);

type Person = {
  id: mongoose.Types.ObjectId;
  /** Audit rows hold the id as lower-case text; an address may spell it in capitals. */
  hex: string;
  email: string;
  /** Bill id to the names the person had there, kept from before they were replaced. */
  names: Map<string, Set<string>>;
};

/** The personal fields of the audit trail: the rows that still hold one, and how it is blanked. */
function auditScrubs({ hex, email, names }: Person) {
  const aboutPerson = { targetType: "user" as const, targetId: hex };
  const byPerson = { actorId: hex };
  const present = { $exists: true };
  const scrubs = [
    {
      filter: {
        $and: [
          { $or: [byPerson, aboutPerson] },
          { $or: [{ "meta.name": present }, { "meta.email": present }, { "meta.reason": present }] },
        ],
      },
      change: { $unset: PERSONAL_META },
    },
    // The name a payment or slip row was written with.
    {
      filter: {
        $or: [
          { ...byPerson, "meta.participant": present },
          // Not a Guest's rows: a Guest holds no account, so it is another person.
          ...[...names].map(([billId, on]) => ({
            actorId: { $not: /^guest:/ },
            targetType: "bill" as const,
            targetId: billId,
            "meta.participant": { $in: [...on] },
          })),
        ],
      },
      change: { $unset: { "meta.participant": 1 } },
    },
    // A row the system wrote about the person (a wrong password, a reset request)
    // holds the address it came from. An Admin's row keeps the Admin's own.
    {
      filter: {
        $and: [
          { $or: [byPerson, { actorId: "system", ...aboutPerson }] },
          { $or: [{ actorEmail: { $ne: null } }, { ip: { $ne: null } }, { userAgent: { $ne: null } }] },
        ],
      },
      change: { $set: NO_ORIGIN },
    },
  ];
  // An export of the trail records what it was filtered by, as typed: the
  // address, or its start with at least the whole name before the "@".
  if (email) {
    const name = email.split("@")[0].length || email.length;
    const typed = Array.from({ length: email.length - name + 1 }, (_, i) => email.slice(0, name + i));
    scrubs.push({
      filter: { "meta.filters.actor": { $in: typed.map((t) => new RegExp(`^${escapeRegex(t)}$`, "i")) } } as never,
      change: { $unset: { "meta.filters.actor": 1 } } as never,
    });
  }
  return scrubs;
}

/** Steps 1 to 3, once. */
async function run(
  person: Person,
  done: Done,
): Promise<{ refusal: EraseResult; bills?: undefined } | { refusal?: undefined; bills: number }> {
  const { id, hex: personId } = person;

  // ----- 1. read and check -----

  const bills = await billsOf(id);

  const open = bills.filter((b) => hasOpenMoney(b, personId));
  if (open.length > 0) return { refusal: refuse("open-money", open, done) };
  const trips = await tripsOf(id);
  const openTrips = openTripsOf(trips, personId);
  if (openTrips.length > 0) return { refusal: refuseTrips(openTrips, done) };

  // One entry per picture: the old create pages could save one on several bills.
  const pictures = new Map<string, BillRow[]>();
  // Addresses stored without a public id, as the first version of the app did.
  const urlsWithoutId = new Set<string>();
  const unclear: BillRow[] = [];
  for (const bill of bills) {
    for (const picture of picturesOn(bill, personId)) {
      const { imageUrl, publicId } = picture;
      const found = pictureId(picture);
      if (found === null) unclear.push(bill);
      if (found) pictures.set(found, [...(pictures.get(found) ?? []), bill]);
      if (!publicId && imageUrl) urlsWithoutId.add(imageUrl);
    }
  }
  // Stored by the server alone (lib/slipCheck.ts), so its id is not in doubt.
  for (const { slip } of trips.flatMap((trip) => transfersOf(trip, personId))) if (slip?.publicId) pictures.set(slip.publicId, []);
  if (unclear.length > 0) return { refusal: refuse("picture-unclear", unclear, done) };
  const ids = [...pictures.keys()];

  // A receipt's id comes from the browser that saved the bill, and an old page
  // could carry one account's receipt into the next account's bill. Every other
  // picture is read: an address holds its id in a form a query cannot compare.
  // With nothing to destroy, nothing of theirs can be lost.
  const stored = { $gt: "" };
  const others =
    ids.length === 0
      ? []
      : await Bill.find({
          createdBy: { $ne: id },
          $or: [
            { receiptImagePublicId: stored },
            { receiptImageUrl: stored },
            { participants: { $elemMatch: { $or: [{ "slipInfo.publicId": stored }, { "slipInfo.imageUrl": stored }] } } },
          ],
        })
          .select("title receiptImageUrl receiptImagePublicId participants.userId participants.slipInfo")
          .sort({ _id: 1 })
          .lean<BillRow[]>();
  const theirs = (bill: BillRow): SlipRow[] => [
    { imageUrl: bill.receiptImageUrl, publicId: bill.receiptImagePublicId },
    ...(bill.participants ?? []).filter((p) => idOf(p.userId) !== personId).map((p) => p.slipInfo ?? {}),
  ];
  const sharing = others.filter((bill) =>
    theirs(bill).some(({ imageUrl, publicId }) => pictures.has(publicId ?? "") || pictures.has(publicIdFromUrl(imageUrl))),
  );
  if (sharing.length > 0) return { refusal: refuse("picture-shared", sharing, done) };
  const maybeSharing = others.filter((bill) => theirs(bill).some(({ imageUrl }) => mayShow(imageUrl, ids)));
  if (maybeSharing.length > 0) return { refusal: refuse("picture-unclear", maybeSharing, done) };

  // ----- 2. destroy the pictures -----

  for (let i = 0; i < ids.length; i += DESTROY_AT_ONCE) {
    const group = ids.slice(i, i + DESTROY_AT_ONCE);
    done.changed = true; // before the answers: one that never came may have worked
    const answers = await Promise.allSettled(group.map(destroyPicture));
    done.progress.pictures += answers.filter((a) => a.status === "fulfilled").length;
    const failed = group.filter((_, n) => answers[n].status === "rejected");
    if (failed.length > 0) {
      console.error("Erasing an account stopped: pictures not removed:", answers.filter((a) => a.status === "rejected"));
      return { refusal: refuse("picture-failed", failed.flatMap((f) => pictures.get(f) ?? []), done) };
    }
  }
  for (const destroyed of ids) done.pictures.add(destroyed);

  // ----- 3. change the rows -----

  // Only the addresses of pictures destroyed above are cleared: a slip sent in
  // the meantime keeps its own, so the next run finds it.
  const inIds = { $in: ids };
  const destroyedAt = (idField: string, urlField: string) => ({
    $or: [{ [idField]: inIds }, { [idField]: { $in: [null, ""] }, [urlField]: { $in: [...urlsWithoutId] } }],
  });
  const slipDestroyed = (at = "") => destroyedAt(`${at}slipInfo.publicId`, `${at}slipInfo.imageUrl`);
  // Mongoose checks the version when a save writes the participants: raising it
  // stops a page or a slip check that read the bill before from writing the old
  // name and slip back (models/bill.ts covers a bill stored without one). A save
  // of the title and description alone checks no version, and writes neither.
  const newVersion = { $inc: { __v: 1 } };
  const write = async (update: PromiseLike<{ modifiedCount: number }>) => {
    const { modifiedCount } = await update;
    if (modifiedCount > 0) done.changed = true;
    return modifiedCount;
  };
  // A version stored as null cannot be raised.
  await write(
    Bill.updateMany({ $or: [{ createdBy: id }, { "participants.userId": id }], __v: { $type: 10 } }, { $set: { __v: 0 } }),
  );

  await write(
    Trip.updateMany(
      { "transfers.slip.publicId": inIds },
      { $set: { "transfers.$[sent].slip.imageUrl": "", "transfers.$[sent].slip.publicId": "" } },
      { arrayFilters: [{ "sent.slip.publicId": inIds }] },
    ),
  );
  await write(Bill.updateMany(
    { createdBy: id, ...destroyedAt("receiptImagePublicId", "receiptImageUrl") },
    { $set: { receiptImageUrl: "" }, $unset: { receiptImagePublicId: 1 }, ...newVersion },
  ));

  const clearSlip = {
    $set: { "participants.$[row].slipInfo.imageUrl": "" },
    $unset: { "participants.$[row].slipInfo.publicId": 1 },
    ...newVersion,
  };
  await write(
    Bill.updateMany({ createdBy: id, participants: { $elemMatch: slipDestroyed() } }, clearSlip, {
      arrayFilters: [slipDestroyed("row.")],
    }),
  );
  await write(
    Bill.updateMany({ participants: { $elemMatch: { userId: id, ...slipDestroyed() } } }, clearSlip, {
      // $and: Mongoose reads an $or beside another key in an array filter wrongly.
      arrayFilters: [{ $and: [{ "row.userId": id }, slipDestroyed("row.")] }],
    }),
  );

  // Before the names are replaced: a run that stops here can still match them.
  for (const bill of bills) {
    const billId = String(bill._id);
    // Where another row of the bill has the name too, an audit row cannot tell
    // who is meant: its text is kept, rather than erase someone else's.
    const taken = new Set((bill.participants ?? []).filter((p) => idOf(p.userId) !== personId).map((p) => p.name));
    for (const name of namesOn(bill, personId).filter((n) => !taken.has(n))) {
      person.names.set(billId, (person.names.get(billId) ?? new Set()).add(name));
    }
  }
  for (const { filter, change } of auditScrubs(person)) await write(AuditLog.updateMany(filter, change));

  done.progress.bills += await write(
    Bill.updateMany(
      { participants: { $elemMatch: { userId: id, name: { $ne: DELETED_USER_NAME } } } },
      { $set: { "participants.$[row].name": DELETED_USER_NAME }, ...newVersion },
      { arrayFilters: [{ "row.userId": id }] },
    ),
  );

  // Still a draft now: one that was opened in the meantime is a bill others are on.
  const drafts = bills.filter((b) => isDraft(b) && idOf(b.createdBy) === personId);
  const { deletedCount } = await Bill.deleteMany({
    _id: { $in: drafts.map((b) => b._id) },
    createdBy: id,
    stage: "draft",
    // A draft that holds a picture got it during the run: it stays, so that the
    // next run destroys the picture before the draft goes.
    receiptImageUrl: { $in: [null, ""] },
    receiptImagePublicId: { $in: [null, ""] },
    $nor: [
      {
        participants: {
          $elemMatch: {
            $or: [{ "slipInfo.imageUrl": { $nin: [null, ""] } }, { "slipInfo.publicId": { $nin: [null, ""] } }],
          },
        },
      },
    ],
  });
  done.drafts += deletedCount;
  done.progress.drafts += deletedCount;
  if (deletedCount > 0) done.changed = true;

  return { bills: bills.length - drafts.length };
}

/** Step 4: what a run was to remove and is still stored. */
async function whatIsLeft(person: Person) {
  const bills = await billsOf(person.id);
  const open = bills.filter((b) => hasOpenMoney(b, person.hex));
  const holding = bills.filter((b) => holdsData(b, person.hex));
  const trips = await tripsOf(person.id);
  const openTrips = openTripsOf(trips, person.hex);
  const slips = trips.some((trip) => transfersOf(trip, person.hex).some((t) => t.slip?.publicId));
  let audit = false;
  for (const { filter } of auditScrubs(person)) audit ||= Boolean(await AuditLog.exists(filter));
  return { open, openTrips, holding, any: holding.length > 0 || slips || audit };
}

/** Runs steps 1 to 4 until nothing is left. */
async function eraseBills(person: Person, done: Done): Promise<EraseResult> {
  for (let runs = 1; ; runs += 1) {
    const { refusal, bills } = await run(person, done);
    if (refusal) return refusal;

    const left = await whatIsLeft(person);
    if (left.open.length > 0) return refuse("open-money", left.open, done);
    if (left.openTrips.length > 0) return refuseTrips(left.openTrips, done);
    if (!left.any) return { ok: true, counts: { bills, drafts: done.drafts, pictures: done.pictures.size } };
    if (runs === MAX_RUNS) return refuse("changed-meanwhile", left.holding, done);
  }
}

/** Step 6: the rows nobody else depends on, and what the audit trail got since step 3. */
async function eraseRecords(person: Person): Promise<void> {
  const { id } = person;
  await FriendRelation.deleteMany({ $or: [{ requesterId: id }, { addresseeId: id }] });
  await Notification.deleteMany({ userId: id });
  await Notification.updateMany({ fromUserId: id }, { $unset: { fromUserId: 1 } });
  await NotificationSettings.deleteMany({ userId: id });
  await LineLinkCode.deleteMany({ userId: id });
  await LunchPlace.deleteMany({ ownerId: id });
  // The invitations name the maker: they go with the rounds.
  const rounds = await LunchRound.find({ makerId: id }).select("_id").lean();
  await Notification.deleteMany({ type: "LUNCH_ROUND", href: { $in: rounds.map((round) => `/lunch/rounds/${round._id}`) } });
  await LunchRound.deleteMany({ makerId: id });
  await LunchRound.updateMany({ people: id }, { $pull: { people: id, strikes: { userId: id } }, $inc: { __v: 1 } });
  await EmailVerification.deleteMany({ kind: "confirm", userId: id });
  await Invite.updateMany({ createdBy: id, revoked: { $ne: true } }, { $set: { revoked: true } });
  for (const { filter, change } of auditScrubs(person)) await AuditLog.updateMany(filter, change);
}

/**
 * Erases a person: their pictures, their name on every bill, their drafts,
 * friends, notices, settings, link codes and invites, their personal fields in
 * the audit trail, and last the account, which stays as a tombstone. A refusal
 * says why (EraseRefusal) and which bills it is about. Throws when the database
 * fails; run it again.
 *
 * `stillAllowed` is asked when the account is already closed (it cannot sign in
 * and counts as no active admin) and not yet erased. Another request that
 * decides after this point sees it closed; one that decided before is seen by
 * `stillAllowed`. So two Admins who delete each other cannot both go on.
 *
 * `progress` is kept up to date while the call works, so the caller still has it
 * when the call refuses or throws.
 */
export async function eraseAccount(
  userId: string,
  {
    stillAllowed = async () => true,
    progress = { bills: 0, drafts: 0, pictures: 0 },
  }: { stillAllowed?: () => Promise<boolean>; progress?: EraseProgress } = {},
): Promise<EraseResult> {
  if (!isObjectIdString(userId)) throw new TypeError("eraseAccount needs an account id");
  const id = new mongoose.Types.ObjectId(userId);

  await connectMongoDB();

  const account = await User.findById(id)
    .select("email createdAt deletedAt")
    .lean<{ email?: string; createdAt?: Date; deletedAt?: Date | null }>();
  const person: Person = { id, hex: id.toHexString(), email: account?.email ?? "", names: new Map() };
  const done: Done = { pictures: new Set(), drafts: 0, changed: false, progress };

  let result = await eraseBills(person, done);
  if (result.refused) return result;

  if (account && !account.deletedAt) {
    // A suspended account stays suspended when this run is refused, so only
    // this run's own mark is taken back. updatedAt is left out of both writes.
    const closedAt = new Date();
    const quietly = { timestamps: false };
    await User.updateOne({ _id: id, disabledAt: null }, { $set: { disabledAt: closedAt } }, quietly);
    const open = () => User.updateOne({ _id: id, disabledAt: closedAt, deletedAt: null }, { $set: { disabledAt: null } }, quietly);

    try {
      if (await stillAllowed()) {
        // A page that read one of their bills before the account was closed can
        // no longer save it with the old name (keepDeletedName, lib/billParticipants.ts).
        await Bill.updateMany({ $or: [{ createdBy: id }, { "participants.userId": id }] }, { $inc: { __v: 1 } });
        result = await eraseBills(person, done);
      } else {
        result = refuse("not-allowed", [], done);
      }
      if (!result.refused) {
        await eraseRecords(person);
        // Only before the tombstone: after it the address is free, and a row for
        // it is somebody's new registration.
        if (person.email) await EmailVerification.deleteMany({ email: person.email });
        // Not when another Admin restored the account in the meantime: it would
        // count as an active admin again.
        const { modifiedCount } = await User.replaceOne(
          { _id: id, deletedAt: null, disabledAt: { $ne: null } },
          tombstoneOf(id, new Date(), account.createdAt),
          quietly,
        );
        if (modifiedCount === 0) result = refuse("changed-meanwhile", [], { ...done, changed: true });
      }
    } catch (error) {
      // Does nothing when the tombstone was stored after all.
      await open().catch((again) => console.error("The account stays suspended:", again));
      throw error;
    }
    if (result.refused) {
      await open();
      return result;
    }
  }

  await eraseRecords(person);
  return result;
}
