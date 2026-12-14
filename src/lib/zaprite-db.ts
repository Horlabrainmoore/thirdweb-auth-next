import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./zaprite-db-schema";

let pool: Pool | undefined;

function getPool() {
  if (!pool) {
    const connectionString = process.env.NEON_DATABASE_URL ?? process.env.POSTGRES_URL;
    if (!connectionString) {
      throw new Error("The connected Neon database URL is unavailable.");
    }
    pool = new Pool({ connectionString, max: 4, idleTimeoutMillis: 30_000 });
  }
  return pool;
}

export function getZapriteDb() {
  return drizzle(getPool(), { schema });
}
