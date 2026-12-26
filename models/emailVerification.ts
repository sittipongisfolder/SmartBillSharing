import mongoose, { Schema, type Model } from "mongoose";

// What a mailed verification link stands for, by `kind`:
//   register: a pending registration (GLOSSARY.md; docs/adr/0003), the sign-up
//             form held until its owner opens the link. It is not an account.
//   confirm:  an account from before asks to prove its address; it has only
//             `userId` and the address that was mailed.
// MongoDB removes a row after it expires (TTL index), up to a minute late, so
// whoever reads one asks for the time too.

type Mailed = {
  _id: mongoose.Types.ObjectId;
  email: string;
  /** sha256 of the token in the link; the token itself is stored nowhere. */
  tokenHash: string;
  expiresAt: Date;
};

export type IPendingRegistration = Mailed & {
  kind: "register";
  /** The id its account will get: new for every form, while a replaced row keeps its _id. */
  accountId: mongoose.Types.ObjectId;
  name: string;
  /** bcrypt, as the account will hold it. */
  passwordHash: string;
  bank: string;
  bankAccountNumber: string;
  promptPayPhone?: string;
};

export type IAddressConfirmation = Mailed & { kind: "confirm"; userId: mongoose.Types.ObjectId };

export type IEmailVerification = IPendingRegistration | IAddressConfirmation;

/** Everything a sign-up form has is required of that kind only. */
function ofRegister(this: { kind?: string }) {
  return this.kind === "register";
}

const emailVerificationSchema = new Schema<IEmailVerification>(
  {
    kind: { type: String, required: true, enum: ["register", "confirm"] },
    email: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User" },
    accountId: { type: Schema.Types.ObjectId, required: ofRegister },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
    name: { type: String, required: ofRegister },
    passwordHash: { type: String, required: ofRegister },
    bank: { type: String, required: ofRegister },
    bankAccountNumber: { type: String, required: ofRegister },
    promptPayPhone: { type: String },
  },
  { versionKey: false },
);

// One pending registration per address: the latest wins.
emailVerificationSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { kind: "register" } });
// One confirmation per account, likewise.
emailVerificationSchema.index({ userId: 1 }, { unique: true, partialFilterExpression: { kind: "confirm" } });

const EmailVerification: Model<IEmailVerification> =
  mongoose.models.EmailVerification || mongoose.model<IEmailVerification>("EmailVerification", emailVerificationSchema);

export default EmailVerification;
