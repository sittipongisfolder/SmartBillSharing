import mongoose, {
  Schema,
  models,
  type InferSchemaType,
  type Model,
} from "mongoose";

const slipInfoSchema = new Schema(
  {
    imageUrl: { type: String, default: "" },
    publicId: { type: String },
    provider: { type: String, default: "" },
    reference: { type: String, default: "" },
    checkedAt: { type: Date },
    verified: { type: Boolean, default: false },
    // SlipOK's receiver was this bill's owner and the slip was not too old, so it
    // could have paid this bill, passed or not. Missing means false.
    receiverMatched: { type: Boolean },
  },
  { _id: false },
);

// The parts of a Share (spec #86): signed amounts that sum to `amount`. `lines`
// holds one amount per Charge line, in the order of the bill's chargeLines.
const partsSchema = new Schema(
  {
    items: { type: Number, required: true },
    lines: { type: [Number], default: [] },
    // Only with whole-baht rounding on.
    rounding: { type: Number },
  },
  { _id: false },
);

const chargeLineSchema = new Schema(
  {
    kind: {
      type: String,
      enum: ["service_charge", "vat", "fee", "food_discount", "fee_discount", "adjustment"],
      required: true,
    },
    name: { type: String, default: "" },
    // As typed, in `unit`; for an adjustment, its amount.
    value: { type: Number, required: true },
    unit: { type: String, enum: ["percent", "baht"], required: true },
    // By-item bills only: the other split types have one rule for every line.
    rule: { type: String, enum: ["in_proportion", "equally"] },
    // As a receipt prints it: a discount is positive, only an adjustment can be
    // negative. A person's part of a discount is negative.
    amount: { type: Number, required: true },
  },
  { _id: false },
);

const participantSchema = new Schema(
  {
    kind: {
      type: String,
      enum: ["user", "guest_placeholder", "guest"],
      default: "user",
      index: true,
    },

    userId: { type: Schema.Types.ObjectId, ref: "User" },
    guestId: { type: Schema.Types.ObjectId, ref: "Guest" },

    name: { type: String, required: true, trim: true },

    // ใช้บอกว่า slot นี้ถูก claim แล้วหรือยัง
    joinedAt: { type: Date },

    // จำนวนเงินสุดท้ายของ participant คนนี้
    amount: { type: Number, required: true, default: 0 },

    // Missing on a bill without Charge lines or rounding, and on a half-done draft.
    parts: { type: partsSchema, default: undefined },

    // The part of `amount` counted as received, in baht. Missing on a row
    // written before it existed: read it through paidAmountOf (lib/billStatus.ts).
    paidAmount: { type: Number, min: 0 },

    // "pending" is only in rows written before payments became paid or unpaid;
    // it is read as paid. Kept in the list so saving a bill that still holds
    // such a row does not fail validation.
    paymentStatus: {
      type: String,
      enum: ["unpaid", "paid", "pending"],
      default: "unpaid",
      index: true,
    },

    slipInfo: { type: slipInfoSchema, default: undefined },
    paidAt: { type: Date },
  },
  // ✅ สำคัญ: ต้องให้ participant มี _id เพื่อเอาไปผูกกับ item
  { _id: true },
);

const itemSchema = new Schema(
  {
    items: { type: String, required: true, trim: true },

    qty: { type: Number, default: 1, min: 1 },
    unitPrice: { type: Number, default: 0, min: 0 },

    // line total ของรายการนี้
    price: { type: Number, required: true, min: 0 },

    splitMode: {
      type: String,
      enum: ["equal", "single", "shared"],
      default: "equal",
    },

    // ✅ ผูก item กับ participant slot โดยตรง
    assignedParticipantIds: {
      type: [Schema.Types.ObjectId],
      default: [],
    },
  },
  { _id: true },
);

const billSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    items: { type: [itemSchema], required: true, default: [] },
    totalPrice: { type: Number, required: true, min: 0 },

    splitType: {
      type: String,
      enum: ["equal", "percentage", "personal"],
      required: true,
    },

    participants: { type: [participantSchema], default: [] },

    // Both are missing on a bill without Charge lines or rounding, as on every
    // bill from before them. Read them through hasCharges (lib/chargeView.ts).
    chargeLines: { type: [chargeLineSchema], default: undefined },
    wholeBaht: { type: Boolean },
    description: { type: String, default: "" },

    // ✅ Receipt image from OCR upload
    receiptImageUrl: { type: String, default: "" },
    receiptImagePublicId: { type: String },

    createdBy: { type: Schema.Types.ObjectId, ref: "User" },

    // The trip this bill is settled with (spec #154): it is not paid by itself.
    tripId: { type: Schema.Types.ObjectId, ref: "Trip", index: { sparse: true } },
    // Set by the trip's Summary to its own start (Trip.summingAt): nothing on the
    // bill can change while the trip carries the same one.
    tripLock: { type: Date },

    // The shop the bill is for, when it came from "กินไหนดี" (lib/lunch/place.ts).
    place: {
      type: new Schema({ key: { type: String, required: true }, name: { type: String, required: true }, lat: Number, lon: Number, mapUrl: String }, { _id: false }),
      default: undefined,
    },

    createdAt: { type: Date, default: Date.now },

    stage: {
      type: String,
      enum: ["draft", "active"],
      default: "active",
      index: true,
    },
    publishedAt: { type: Date },
    draftExpiresAt: { type: Date, default: undefined },

    billStatus: {
      type: String,
      enum: ["unpaid", "pending", "paid"],
      default: "unpaid",
      index: true,
    },
  },
  { timestamps: false },
);

// Mongoose checks no version for a bill that was read without one (stored
// without __v, or with null). Such a save writes the participants only while
// there is still none, so it cannot undo a write made in the meantime
// (lib/eraseAccount.ts).
billSchema.pre("save", function () {
  const unversioned = !this.isNew && this.isSelected("__v") && this.get("__v") == null && this.isModified("participants");
  // null matches a missing version and a null one.
  if (unversioned) this.$where = { __v: null };
});

// $where stays on the document: left there, a later doc.deleteOne() of a bill
// that has a version by then would delete nothing.
billSchema.post("save", function () {
  this.$where = undefined as never;
});
billSchema.post("save", function (error: Error, _doc: unknown, next: (error: Error) => void) {
  (this as unknown as { $where?: unknown }).$where = undefined;
  next(error);
});

billSchema.index({ stage: 1, createdBy: 1 });
billSchema.index({ createdBy: 1 });
billSchema.index({ billStatus: 1, createdAt: -1 });
billSchema.index({ "participants.userId": 1 });
billSchema.index({ "participants.guestId": 1 });
billSchema.index(
  { draftExpiresAt: 1 },
  {
    expireAfterSeconds: 0,
    partialFilterExpression: { stage: "draft" },
  }
);  

export type BillSchemaType = InferSchemaType<typeof billSchema>;
type BillModelType = Model<BillSchemaType>;

const Bill =
  (models.Bill as BillModelType) ||
  mongoose.model<BillSchemaType>("Bill", billSchema);

export default Bill;