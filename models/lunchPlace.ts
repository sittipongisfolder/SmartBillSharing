import mongoose, { Schema, type Model } from "mongoose";

// A shop a User added to their own list for "กินไหนดี" (#20): the ones the map
// does not know. Private to its owner.

export interface ILunchPlace {
  _id: mongoose.Types.ObjectId;
  ownerId: mongoose.Types.ObjectId;
  name: string;
  /** A Google Maps address, or "". */
  mapUrl: string;
  createdAt: Date;
}

const lunchPlaceSchema = new Schema<ILunchPlace>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    mapUrl: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const LunchPlace: Model<ILunchPlace> = mongoose.models.LunchPlace || mongoose.model<ILunchPlace>("LunchPlace", lunchPlaceSchema);

export default LunchPlace;
