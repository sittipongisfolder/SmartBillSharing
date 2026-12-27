import mongoose, { Schema, type Model } from "mongoose";

// One row per bank transfer that paid a share. The unique index is what stops
// the same slip from paying twice: two requests sent together cannot both
// insert the same reference.

export interface ISlipReference {
  reference: string;
  billId: mongoose.Types.ObjectId;
  /** "user:<id>" or "guest:<id>": who this transfer paid for. */
  participantKey: string;
  createdAt: Date;
}

const slipReferenceSchema = new Schema<ISlipReference>(
  {
    reference: { type: String, required: true, unique: true },
    billId: { type: Schema.Types.ObjectId, ref: "Bill", required: true, index: true },
    participantKey: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const SlipReference: Model<ISlipReference> =
  mongoose.models.SlipReference ||
  mongoose.model<ISlipReference>("SlipReference", slipReferenceSchema);

export default SlipReference;
