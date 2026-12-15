import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { bootEnv } from "../env";
import * as schema from "./schema";

export type Db = ReturnType<typeof drizzle<typeof schema>>;
let client: ReturnType<typeof postgres> | null = null;
let instance: Db | null = null;

export function db(): Db {
  if (!instance) {
    client = postgres(bootEnv().databaseUrl, { max: 10, onnotice: () => {} });
    instance = drizzle(client, { schema });
  }
  return instance;
}

export async function closeDb() {
  if (client) await client.end({ timeout: 5 });
  client = null;
  instance = null;
}

export { schema };
