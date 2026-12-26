import mongoose, { Schema, type Model } from "mongoose";

// A pending registration (GLOSSARY.md; docs/adr/0003): the sign-up form, held
// until its owner opens the link mailed to the address. It is not an account.
// MongoDB removes a row after it expires (TTL index), up to a minute late, so
// whoever reads one asks for the time too.

export interface IEmailVerification {
  _id: mongoose.Types.ObjectId;
  kind: "register";
  email: string;
  /** The id its account will get: new for every form, while a replaced row keeps its _id. */
  accountId: mongoose.Types.ObjectId;
  /** sha256 of the token in the link; the token itself is stored nowhere. */
  tokenHash: string;
  expiresAt: Date;
  name: string;
  /** bcrypt, as the account will hold it. */
  passwordHash: string;
  bank: string;
  bankAccountNumber: string;
  promptPayPhone?: string;
}

const emailVerificationSchema = new Schema<IEmailVerification>(
  {
    kind: { type: String, required: true, enum: ["register"] },
    email: { type: String, required: true },
    accountId: { type: Schema.Types.ObjectId, required: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
    name: { type: String, required: true },
    passwordHash: { type: String, required: true },
    bank: { type: String, required: true },
    bankAccountNumber: { type: String, required: true },
    promptPayPhone: { type: String },
  },
  { versionKey: false },
);

// One pending registration per address: the latest wins.
emailVerificationSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { kind: "register" } });

const EmailVerification: Model<IEmailVerification> =
  mongoose.models.EmailVerification || mongoose.model<IEmailVerification>("EmailVerification", emailVerificationSchema);

export default EmailVerification;
