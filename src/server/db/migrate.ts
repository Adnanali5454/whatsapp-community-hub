import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db } from "./index";

/** Applies the SQL migrations in ./drizzle. Run on every start of the API; safe to repeat. */
export async function runMigrations(folder = path.resolve(process.cwd(), "drizzle")) {
  await migrate(db(), { migrationsFolder: folder });
}
