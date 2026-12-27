import mongoose from "mongoose";

// One connection per server instance. A failure is thrown to the caller, so a
// route answers with an error instead of running its queries against nothing.

let connecting: Promise<typeof mongoose> | null = null;

// A preview of a pull request runs code nobody has merged, and Vercel may hand it
// the production address: it only ever uses a database of its own.
const databaseVariable = () => (process.env.VERCEL_ENV === "preview" ? "PREVIEW_MONGODB_URI" : "MONGODB_URI");

export const connectMongoDB = async (): Promise<void> => {
  if (mongoose.connection.readyState === 1) return;

  const name = databaseVariable();
  const uri = process.env[name];
  if (!uri) {
    throw new Error(`${name} is not defined in environment variables.`);
  }

  if (!connecting) {
    connecting = mongoose.connect(uri).catch((error) => {
      connecting = null;
      throw error;
    });
  }

  await connecting;
};
