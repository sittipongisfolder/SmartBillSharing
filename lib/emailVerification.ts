// Pending registrations (GLOSSARY.md; docs/adr/0003): an account is created only
// when the owner of an address opens the link mailed to it and presses the button.

import mongoose from "mongoose";
import { recordAudit } from "@/lib/audit";
import { connectMongoDB } from "@/lib/mongodb";
import { resolveAppUrl } from "@/lib/passwordReset";
import { takenField, takenFieldOf, type TakenField } from "@/lib/takenField";
import { generateToken, hashToken } from "@/lib/tokens";
import { isDuplicateKeyError } from "@/lib/validation";
import EmailVerification, { type IEmailVerification } from "@/models/emailVerification";
import User from "@/models/user";

export const EMAIL_VERIFICATION_TTL_HOURS = 24;

export type RegistrationForm = Pick<
  IEmailVerification,
  "name" | "email" | "passwordHash" | "bank" | "bankAccountNumber" | "promptPayPhone"
>;

/** The link's page. Opening it changes nothing; the button on it does. */
export function buildVerifyEmailUrl(token: string): string {
  return `${resolveAppUrl()}/verify-email?token=${encodeURIComponent(token)}`;
}

/**
 * Stores the form in place of an earlier one for the address, whose link stops
 * working. Answers the token for the link: it is stored nowhere, only its hash.
 */
export async function savePendingRegistration(form: RegistrationForm): Promise<string> {
  await connectMongoDB();
  const token = generateToken();
  const row = {
    ...form,
    kind: "register" as const,
    accountId: new mongoose.Types.ObjectId(),
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000),
  };
  const save = () => EmailVerification.replaceOne({ kind: "register", email: form.email }, row, { upsert: true });
  // Sent twice at once: both insert and one loses. Then the row is there to replace.
  await save().catch((error) => {
    if (!isDuplicateKeyError(error)) throw error;
    return save();
  });
  return token;
}

export type ConfirmResult =
  | { ok: true }
  /** Used, expired, replaced or unknown; or its account was deleted since. */
  | { ok: false; reason: "invalid" }
  /** Another account has it by now. Nothing was created, and the link is spent. */
  | { ok: false; reason: "taken"; field: TakenField }
  /** The database failed. Pressing again goes on from where this press stopped. */
  | { ok: false; reason: "retry" };

/**
 * Creates the account of a pending registration, then removes the row. In this
 * order a press that dies in between loses nothing: the next one finds the
 * account by the row's `accountId` and finishes. That id is also what makes one
 * account of two presses at once. The press that removes the row writes the
 * audit rows, so they are written once. If the function dies after the removal,
 * or its answer is lost, they are missing; the account is there.
 */
export async function confirmRegistration(token: string): Promise<ConfirmResult> {
  try {
    await connectMongoDB();
    const row = await EmailVerification.findOne({
      kind: "register",
      tokenHash: hashToken(token),
      expiresAt: { $gt: new Date() },
    }).lean<IEmailVerification | null>();
    if (!row) return { ok: false, reason: "invalid" };

    const { account, field, created } = await accountOf(row);
    // By the hash too: a newer registration may have replaced the row meanwhile.
    const { deletedCount } = await EmailVerification.deleteOne({ _id: row._id, tokenHash: row.tokenHash });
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
    return { ok: true };
  } catch (error) {
    logFailure(error);
    return { ok: false, reason: "retry" };
  }
}

type AccountState = { account?: "live" | "deleted"; created?: boolean; field?: TakenField };

/** Finds the account of the row or creates it; `field` when another account is in the way. */
async function accountOf(row: IEmailVerification): Promise<AccountState> {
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

/** Not the error itself: the database quotes the row, which is personal data. */
function logFailure(error: unknown): void {
  const { name, code } = error as { name?: string; code?: unknown };
  console.error("Confirming a registration failed:", { name, code });
}
