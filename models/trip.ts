import mongoose, { Schema, type Model } from "mongoose";

// The bills of one group of Users, settled together (spec #154). The bills
// point at their trip (Bill.tripId); lib/trip/store.ts says how the two are kept
// in step without a transaction.

/** `summing`: the maker's Summary is being worked out; to everybody else the trip is still open. */
export type TripStatus = "open" | "summing" | "summed" | "closed";

export type TripTransfer = {
  _id: mongoose.Types.ObjectId;
  fromId: mongoose.Types.ObjectId;
  toId: mongoose.Types.ObjectId;
  amount: number;
  status: "unpaid" | "paid";
  paidAt?: Date;
  /** The receiver said so, without a slip that passed. */
  byHand?: boolean;
  /** With byHand: an Admin said so in place of the receiver. */
  byAdmin?: boolean;
  /** References of refused slips whose money did reach the receiver: their word may stand for them. */
  reached?: string[];
  /** The last slip sent, passed or not. For its sender and receiver only. */
  slip?: { imageUrl: string; publicId: string; reference: string; checkedAt: Date; verified: boolean };
};

export interface ITrip {
  _id: mongoose.Types.ObjectId;
  name: string;
  makerId: mongoose.Types.ObjectId;
  /** The maker is one of them. */
  people: mongoose.Types.ObjectId[];
  status: TripStatus;
  /** When the last Summary began. Its bills carry the same time as their lock, so two Summaries never share one. */
  summingAt?: Date;
  summedAt?: Date;
  /** When the first Transfer was confirmed. From then on the trip is never opened again, also when that one is taken back. */
  confirmedAt?: Date;
  closedAt?: Date;
  transfers: TripTransfer[];
  createdAt: Date;
}

const transferSchema = new Schema<TripTransfer>({
  fromId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  toId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  amount: { type: Number, required: true, min: 0.01 },
  status: { type: String, enum: ["unpaid", "paid"], default: "unpaid" },
  paidAt: { type: Date },
  byHand: { type: Boolean },
  byAdmin: { type: Boolean },
  reached: { type: [String], default: undefined },
  slip: {
    type: new Schema(
      {
        imageUrl: { type: String, default: "" },
        publicId: { type: String, default: "" },
        reference: { type: String, default: "" },
        checkedAt: { type: Date },
        verified: { type: Boolean, default: false },
      },
      { _id: false },
    ),
    default: undefined,
  },
});

const tripSchema = new Schema<ITrip>(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    makerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    people: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [], index: true },
    status: { type: String, enum: ["open", "summing", "summed", "closed"], default: "open" },
    summingAt: { type: Date },
    summedAt: { type: Date },
    confirmedAt: { type: Date },
    closedAt: { type: Date },
    transfers: { type: [transferSchema], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const Trip: Model<ITrip> = mongoose.models.Trip || mongoose.model<ITrip>("Trip", tripSchema);

export default Trip;
