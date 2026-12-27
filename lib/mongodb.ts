import mongoose from "mongoose";

// One connection per server instance. A failure is thrown to the caller, so a
// route answers with an error instead of running its queries against nothing.

let connecting: Promise<typeof mongoose> | null = null;

export const connectMongoDB = async (): Promise<void> => {
  if (mongoose.connection.readyState === 1) return;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not defined in environment variables.");
  }

  if (!connecting) {
    connecting = mongoose.connect(uri).catch((error) => {
      connecting = null;
      throw error;
    });
  }

  await connecting;
};
