// Database connection for local SQLite (dev) and Turso (production)
// Uses drizzle-orm with @libsql/client for libSQL compatibility

import { drizzle } from "drizzle-orm/libsql";
import { createClient } from "@libsql/client";

// Database URL: use TURSO_DATABASE_URL env var, or local SQLite file in dev
const databaseUrl = process.env.TURSO_DATABASE_URL || "file:local.db";

// For Turso production, also set TURSO_AUTH_TOKEN env var
// const authToken = process.env.TURSO_AUTH_TOKEN;

// Create libSQL client
const libsqlClient = createClient({
  url: databaseUrl,
  // authToken: authToken,
});

// Export drizzle instance configured for libSQL
export const db = drizzle(libsqlClient);