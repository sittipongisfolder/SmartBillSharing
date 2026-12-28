import mongoose, { Schema, type Model } from "mongoose";

// A round of "กินไหนดี" shared with friends (#177): a short list of shops, one
// strike per person, and the shops the maker's spins gave. It holds the shops near
// the place its maker searched, so it lives 24 hours and is then deleted by MongoDB.
// A shop has no distance here: distances to a few shops give the maker's own
// position back, to the metre, to the server and to everyone on the round.

export interface RoundShop {
  key: string;
  name: string;
  kind?: string;
  lat?: number;
  lon?: number;
  mapUrl?: string;
  own?: boolean;
}

export interface ILunchRound {
  _id: mongoose.Types.ObjectId;
  makerId: mongoose.Types.ObjectId;
  /** Everyone on the round, the maker first. */
  people: mongoose.Types.ObjectId[];
  shops: RoundShop[];
  strikes: Array<{ userId: mongoose.Types.ObjectId; key: string }>;
  /** The keys the spins gave, the newest last. Once there is one, nobody strikes any more. */
  results: string[];
  expiresAt: Date;
  createdAt: Date;
  __v: number;
}

const shopSchema = new Schema<RoundShop>(
  { key: { type: String, required: true }, name: { type: String, required: true }, kind: String, lat: Number, lon: Number, mapUrl: String, own: Boolean },
  { _id: false },
);

const lunchRoundSchema = new Schema<ILunchRound>(
  {
    makerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    people: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], index: true },
    shops: { type: [shopSchema], default: [] },
    strikes: { type: [new Schema({ userId: { type: Schema.Types.ObjectId, ref: "User", required: true }, key: { type: String, required: true } }, { _id: false })], default: [] },
    results: { type: [String], default: [] },
    // MongoDB removes the round at this time.
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const LunchRound: Model<ILunchRound> = mongoose.models.LunchRound || mongoose.model<ILunchRound>("LunchRound", lunchRoundSchema);

export default LunchRound;
