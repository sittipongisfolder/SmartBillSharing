import mongoose, { Schema, type Model } from "mongoose";

// One row per bank transfer that paid a share. The unique index is what stops
// the same slip from paying twice: two requests sent together cannot both
// insert the same reference.

export interface ISlipReference {
  reference: string;
  /** The bill it paid a share of, or else the trip it paid a Transfer of. */
  billId?: mongoose.Types.ObjectId;
  tripId?: mongoose.Types.ObjectId;
  /** "user:<id>", "guest:<id>" or "transfer:<id>": who or what this transfer paid for. */
  participantKey: string;
  createdAt: Date;
}

const slipReferenceSchema = new Schema<ISlipReference>(
  {
    reference: { type: String, required: true, unique: true },
    billId: { type: Schema.Types.ObjectId, ref: "Bill", index: true },
    tripId: { type: Schema.Types.ObjectId, ref: "Trip" },
    participantKey: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const SlipReference: Model<ISlipReference> =
  mongoose.models.SlipReference ||
  mongoose.model<ISlipReference>("SlipReference", slipReferenceSchema);

export default SlipReference;
