import mongoose, { Schema, type Model } from "mongoose";

// One short lease lock per guarded rule (today: "last-admin"). Requests that
// could remove an active admin take it before they count and write, so two of
// them cannot both count and then both write. The lease expires on its own, so
// a request that dies while holding it cannot block admins for good.

export interface IAdminGuard {
  key: string;
  owner: string;
  expiresAt: Date;
}

const adminGuardSchema = new Schema<IAdminGuard>({
  key: { type: String, required: true, unique: true },
  owner: { type: String, required: true },
  expiresAt: { type: Date, required: true },
});

const AdminGuard: Model<IAdminGuard> =
  mongoose.models.AdminGuard || mongoose.model<IAdminGuard>("AdminGuard", adminGuardSchema);

export default AdminGuard;
