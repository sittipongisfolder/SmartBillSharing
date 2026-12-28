import mongoose, { Schema, Document, Model } from "mongoose";

type UserRole = "user" | "admin";

type LineInfo = {
  userId: string | null; // LINE userId ที่ได้จาก webhook
  linkedAt: Date | null; // เวลาที่ผูกสำเร็จ
};

interface IUser extends Document {
  name: string;
  email: string;
  password: string;
  resetPasswordToken?: string;
  resetPasswordExpiresAt?: Date | null;
  /** Sessions that signed in before this end (lib/authOptions.ts). */
  passwordChangedAt?: Date | null;
  /** One-time key letting the session that changed the password stay signed in. */
  passwordChangeKeyHash?: string | null;
  /** Set by an admin: the account cannot sign in and its sessions end. */
  disabledAt?: Date | null;
  /** Sessions that signed in before this end (an admin's "sign out everywhere"). */
  sessionsRevokedAt?: Date | null;
  /** Set when the person's data was erased: this row is a tombstone (lib/deletedUser.ts). */
  deletedAt?: Date | null;
  /** When the owner proved the address by a mailed link. Missing or null on accounts from before; nothing at sign-in asks for it. */
  emailVerifiedAt?: Date | null;

  bank: string;
  bankAccountNumber: string;
  /** The name the bank has for the account, when the person gave it: a slip naming somebody else is refused. */
  bankAccountName?: string;

  // ✅ PromptPay ไม่บังคับ
  promptPayPhone?: string;

  role?: UserRole;

  // ✅ เพิ่มสำหรับ LINE OA
  line?: LineInfo;
  lineNotifyEnabled?: boolean;
}

const userSchema: Schema<IUser> = new Schema(
  {
    name: { type: String, required: true, trim: true },

    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      unique: true,
      index: true,
    },

    password: { type: String, required: true },

  resetPasswordToken: { type: String, default: null, index: true },

  resetPasswordExpiresAt: { type: Date, default: null },

  passwordChangedAt: { type: Date, default: null },

  passwordChangeKeyHash: { type: String, default: null },

  disabledAt: { type: Date, default: null },

  sessionsRevokedAt: { type: Date, default: null },

  deletedAt: { type: Date, default: null },

  emailVerifiedAt: { type: Date }, // no default: an account from before has none

    bank: { type: String, required: true, trim: true },

    bankAccountNumber: {
      type: String,
      required: true,
      trim: true,
      match: [/^\d{10,12}$/, "bankAccountNumber must be 10-12 digits"],
    },

    bankAccountName: { type: String, trim: true, maxlength: 100 },

    promptPayPhone: {
      type: String,
      required: false,
      trim: true,
      unique: true,
      sparse: true,
      index: true,
      match: [/^0\d{9}$/, "promptPayPhone must be 10 digits and start with 0"],
    },

    role: { type: String, enum: ["user", "admin"], default: "user" },

    // ✅ LINE OA link
    line: {
      userId: { type: String }, // ❌ ไม่ต้อง default null
      linkedAt: { type: Date }, // ❌ ไม่ต้อง default null
    },

    // ✅ เปิด/ปิดแจ้งเตือน LINE (ใช้กับ lineNotifyEnabled)
    lineNotifyEnabled: { type: Boolean, default: false },
  },
  { timestamps: true },
);

// ✅ ทำ index ให้ line.userId เป็น unique แบบ sparse (กัน null ชนกัน)
userSchema.index(
  { "line.userId": 1 },
  {
    unique: true,
    partialFilterExpression: { "line.userId": { $type: "string" } },
  }
);

// ✅ กันปัญหา hot-reload + ใช้ schema เดียว
const User: Model<IUser> =
  mongoose.models.User || mongoose.model<IUser>("User", userSchema);

export default User;
