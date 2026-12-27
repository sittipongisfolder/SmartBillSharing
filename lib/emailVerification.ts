// The mailed links that prove an address (GLOSSARY.md; docs/adr/0003). For a
// pending registration, pressing the button creates the account; for an account
// from before, it marks the address as verified.

import mongoose from "mongoose";
import { recordAudit } from "@/lib/audit";
import { logErrorCodes } from "@/lib/errorCodes";
import { connectMongoDB } from "@/lib/mongodb";
import { resolveAppUrl } from "@/lib/passwordReset";
import { takenField, takenFieldOf, type TakenField } from "@/lib/takenField";
import { generateToken, hashToken } from "@/lib/tokens";
import { isDuplicateKeyError } from "@/lib/validation";
import { RATE_LIMITS, consumeRateLimit, giveBackRateLimit, isRateLimited, type RateLimitRule } from "@/lib/rateLimit";
import EmailVerification, {
  type IAddressConfirmation,
  type IEmailVerification,
  type IPendingRegistration,
} from "@/models/emailVerification";
import User from "@/models/user";

export const EMAIL_VERIFICATION_TTL_HOURS = 24;

export type RegistrationForm = Pick<
  IPendingRegistration,
  "name" | "email" | "passwordHash" | "bank" | "bankAccountNumber" | "promptPayPhone"
>;

/**
 * The link's page. Opening it changes nothing; the button on it does. `kind` in
 * the address only picks the page's words: what the press does is in the record.
 */
export function buildVerifyEmailUrl(token: string, kind: IEmailVerification["kind"] = "register"): string {
  return `${resolveAppUrl()}/verify-email?token=${encodeURIComponent(token)}${kind === "confirm" ? "&kind=confirm" : ""}`;
}

const expiry = () => new Date(Date.now() + EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000);

const DAY_KEY = "verification-mail:day";

export type MailBudget = { allowed: true } | { allowed: false; by: "day" } | { allowed: false; by: "key"; retryAfterSeconds: number };

/**
 * Counts one verification mail, and says whether it may be sent. Ask only when
 * there is a mail to send. A refusal by one limit uses up nothing of
 * the other, so trying on one address cannot empty the day's budget.
 */
export async function takeMailBudget(key: string, rule: RateLimitRule): Promise<MailBudget> {
  const day = RATE_LIMITS.verificationMailPerDay;
  if (!(await isRateLimited(DAY_KEY, day))) {
    const own = await consumeRateLimit(key, rule);
    if (!own.allowed) return { allowed: false, by: "key", retryAfterSeconds: own.retryAfterSeconds };
    if ((await consumeRateLimit(DAY_KEY, day)).allowed) return { allowed: true };
  }
  console.error("A verification mail was not sent: the daily budget is used up.");
  return { allowed: false, by: "day" };
}

const addressKey = (email: string) => `verification-mail:email:${email}`;
/** For one mail about a registration. renewPendingRegistration takes it itself. */
export const takeAddressBudget = (email: string) => takeMailBudget(addressKey(email), RATE_LIMITS.verificationMailPerEmail);

/** An address no row can have: register refuses an empty one. */
const NO_ADDRESS = "";

/**
 * Stores the form in place of an earlier one for the address, whose link stops
 * working: the latest registration wins, or a corrected account number would be
 * lost and the old link create the account with the wrong one. Answers the token
 * for the link: it is stored nowhere, only its hash. The caller takes the budget
 * for the mail; past a limit "send again" mails a link later.
 *
 * For an address that has an account nothing is stored, and the answer is null.
 * The same call is made all the same, aimed at no row, so that its
 * failure does not show that there is an account, and its time hardly does: it
 * is a few milliseconds faster (docs/adr/0003).
 */
export async function savePendingRegistration(form: RegistrationForm, { hasAccount }: { hasAccount: boolean }): Promise<string | null> {
  await connectMongoDB();
  const token = generateToken();
  const row = {
    ...form,
    kind: "register" as const,
    accountId: new mongoose.Types.ObjectId(),
    tokenHash: hashToken(token),
    expiresAt: expiry(),
  };
  const email = hasAccount ? NO_ADDRESS : form.email;
  await saveOverRace(() => EmailVerification.replaceOne({ kind: "register", email }, row, { upsert: !hasAccount }));
  return hasAccount ? null : token;
}

/** Sent twice at once: both insert and one loses. Then the row is there to replace. */
async function saveOverRace<T>(save: () => PromiseLike<T>): Promise<T> {
  try {
    return await save();
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    return save();
  }
}

/**
 * Makes the earlier link work again after the mail with the new one failed, if
 * the row still holds the new one. Says whether it did. When two sends overlap
 * and both fail, what comes back may be the other's link, which nobody got.
 */
async function putLinkBack(filter: object, newHash: string, earlier: Pick<IEmailVerification, "email" | "tokenHash" | "expiresAt">) {
  const { email, tokenHash, expiresAt } = earlier;
  // Run out by now: its time would take the row away with it.
  if (expiresAt <= new Date()) return false;
  const { modifiedCount } = await EmailVerification.updateOne({ ...filter, tokenHash: newHash }, { $set: { email, tokenHash, expiresAt } });
  return modifiedCount === 1;
}

/** A form is held no longer than this after the registration, however often its link is asked for. */
export const PENDING_REGISTRATION_MAX_DAYS = 7;

/**
 * A new link for the pending registration of an address; the form stays and the
 * earlier link stops working. Null when there is none, when a limit stops the
 * mail, when another request has just renewed or replaced it and mails that
 * link, or when a new link of 24 hours would keep the form past its last day.
 * `putBack` undoes it: for a mail that failed.
 */
export async function renewPendingRegistration(
  email: string,
): Promise<{ token: string; name: string; bankAccountNumber: string; putBack: () => Promise<boolean> } | null> {
  await connectMongoDB();
  const live = { kind: "register" as const, email, expiresAt: { $gt: new Date() } };
  const row = await EmailVerification.findOne(live).lean<IPendingRegistration | null>();
  if (!row) return null;
  // accountId is made at the registration and kept by a renewal, so its time is the registration's.
  const lastDay = row.accountId.getTimestamp().getTime() + PENDING_REGISTRATION_MAX_DAYS * 24 * 60 * 60 * 1000;
  const expiresAt = expiry();
  if (expiresAt.getTime() > lastDay) return null;
  if (!(await takeAddressBudget(email)).allowed) return null;

  const token = generateToken();
  const tokenHash = hashToken(token);
  const { modifiedCount } = await EmailVerification.updateOne({ _id: row._id, tokenHash: row.tokenHash }, { $set: { tokenHash, expiresAt } });
  if (modifiedCount === 0) {
    // Counted, but nothing is mailed.
    await giveBackRateLimit(addressKey(email));
    await giveBackRateLimit(DAY_KEY);
    return null;
  }
  return { token, name: row.name, bankAccountNumber: row.bankAccountNumber, putBack: () => putLinkBack({ _id: row._id }, tokenHash, row) };
}

/**
 * The link for an account from before, in place of its earlier one. The caller
 * has taken the budget. `putBack` is for a mail that failed; it says whether
 * there was an earlier link that works again.
 */
export async function saveAddressConfirmation(
  userId: mongoose.Types.ObjectId,
  email: string,
): Promise<{ token: string; putBack: () => Promise<boolean> }> {
  await connectMongoDB();
  const token = generateToken();
  const tokenHash = hashToken(token);
  const mine = { kind: "confirm" as const, userId };
  const row = { ...mine, email, tokenHash, expiresAt: expiry() };
  const earlier = await saveOverRace(() =>
    EmailVerification.findOneAndReplace(mine, row, { upsert: true, returnDocument: "before" }).lean<IAddressConfirmation | null>(),
  );
  const putBack = async () => earlier !== null && putLinkBack(mine, tokenHash, earlier);
  return { token, putBack };
}

export type ConfirmResult =
  | { ok: true; kind: IEmailVerification["kind"] }
  /** Used, expired, replaced or unknown; or its account was deleted since. */
  | { ok: false; reason: "invalid" }
  /** Another account has it by now. Nothing was created, and the link is spent. */
  | { ok: false; reason: "taken"; field: TakenField }
  /** The database failed. Pressing again goes on from where this press stopped. */
  | { ok: false; reason: "retry" };

/** Does what the link is for. One kind never does the other's job. */
export async function confirmLink(token: string): Promise<ConfirmResult> {
  try {
    await connectMongoDB();
    const row = await EmailVerification.findOne({
      tokenHash: hashToken(token),
      expiresAt: { $gt: new Date() },
    }).lean<IEmailVerification | null>();
    if (row?.kind === "register") return await confirmRegistration(row);
    if (row?.kind === "confirm") return await confirmAddress(row);
    return { ok: false, reason: "invalid" };
  } catch (error) {
    logErrorCodes("Confirming an address failed:", error);
    return { ok: false, reason: "retry" };
  }
}

/**
 * Creates the account of a pending registration, then removes the row. In this
 * order a press that dies in between loses nothing: the next one finds the
 * account by the row's `accountId` and finishes. That id is also what makes one
 * account of two presses at once. The press that removes the row writes the
 * audit rows, so they are written once. If the function dies after the removal,
 * or its answer is lost, they are missing; the account is there.
 */
async function confirmRegistration(row: IPendingRegistration): Promise<ConfirmResult> {
  const { account, field, created } = await accountOf(row);
  // By accountId, not only _id: a newer registration may have taken the row
  // over meanwhile. A renewed link of this same form keeps the id, and goes too.
  const { deletedCount } = await EmailVerification.deleteOne({ _id: row._id, accountId: row.accountId });
  if (field) return { ok: false, reason: "taken", field };
  // An Admin deleted the account since: what is left is a tombstone.
  if (account === "deleted") return { ok: false, reason: "invalid" };

  // A replaced row is still there, and nobody else will write for this one.
  const replaced = deletedCount === 0 && created && (await EmailVerification.exists({ _id: row._id }));
  if (deletedCount === 1 || replaced) {
    const id = String(row.accountId);
    const actor = { kind: "user" as const, id, email: row.email };
    await recordAudit({ actor, action: "USER_REGISTERED", targetType: "user", targetId: id });
    await recordAudit({ actor, action: "EMAIL_VERIFIED", targetType: "user", targetId: id });
  }
  return { ok: true, kind: "register" };
}

/**
 * Marks the account's address as verified, if it is still the one that was
 * mailed, then removes the record, so a press that dies in between can be
 * repeated. The press that sets the field writes the audit row. A suspended
 * account is marked too: the address is proved, and it stays suspended.
 */
async function confirmAddress({ _id, userId, email, tokenHash }: IAddressConfirmation): Promise<ConfirmResult> {
  const account = { _id: userId, email, deletedAt: null };
  const { modifiedCount } = await User.updateOne({ ...account, emailVerifiedAt: null }, { $set: { emailVerifiedAt: new Date() } });
  if (modifiedCount === 1) {
    const id = String(userId);
    await recordAudit({ actor: { kind: "user", id, email }, action: "EMAIL_VERIFIED", targetType: "user", targetId: id });
  }
  // Not set now: verified already (another press, a password reset), or not that account any more.
  const verified = modifiedCount === 1 || Boolean(await User.exists(account));
  await EmailVerification.deleteOne({ _id, tokenHash });
  return verified ? { ok: true, kind: "confirm" } : { ok: false, reason: "invalid" };
}

type AccountState = { account?: "live" | "deleted"; created?: boolean; field?: TakenField };

/** Finds the account of the row or creates it; `field` when another account is in the way. */
async function accountOf(row: IPendingRegistration): Promise<AccountState> {
  const { accountId, name, email, passwordHash, bank, bankAccountNumber, promptPayPhone } = row;
  const find = async (): Promise<AccountState | null> => {
    const user = await User.findById(accountId).select("deletedAt").lean<{ deletedAt?: Date | null } | null>();
    return user && { account: user.deletedAt ? "deleted" : "live" };
  };

  const before = await find();
  if (before) return before;
  let field = await takenField({ email, name, bankAccountNumber, promptPayPhone });
  if (!field) {
    try {
      await User.create({
        _id: accountId,
        name,
        email,
        password: passwordHash,
        bank,
        bankAccountNumber,
        ...(promptPayPhone ? { promptPayPhone } : {}),
        role: "user",
        emailVerifiedAt: new Date(),
      });
      return { account: "live", created: true };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      field = takenFieldOf(error);
      if (!field) {
        const same = await find();
        if (same) return same;
        throw error;
      }
    }
  }
  // Taken, but perhaps by this very account: another press made it a moment ago.
  return (await find()) ?? { field };
}
