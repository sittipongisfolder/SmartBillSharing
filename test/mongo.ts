// A throwaway MongoDB for tests that run real route handlers (see #19).
// Usage: call startTestMongo() in beforeAll and stopTestMongo() in afterAll.
// It sets MONGODB_URI, so the app's own connectMongoDB() connects to it.
// The mongod binary is downloaded on the first test run (not at install: the
// postinstall download is off in package.json) into node_modules/.cache.

import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

let server: MongoMemoryServer | null = null;

export async function startTestMongo(): Promise<void> {
  server = await MongoMemoryServer.create();
  process.env.MONGODB_URI = server.getUri("smartbill-test");
  await mongoose.connect(process.env.MONGODB_URI);
}

export async function stopTestMongo(): Promise<void> {
  await mongoose.disconnect();
  await server?.stop();
  server = null;
}

/** Empties every collection between tests; indexes stay. */
export async function clearTestMongo(): Promise<void> {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
}
