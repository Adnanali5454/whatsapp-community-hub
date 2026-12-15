/**
 * The only configuration read from the environment. Everything else lives in the database and is edited in the admin panel (Settings).
 * These two cannot live in the database: one is how to reach it, the other decrypts what is stored in it.
 */
export interface BootEnv {
  databaseUrl: string;
  masterKey: string;
  port: number;
  host: string;
}

export function bootEnv(env: NodeJS.ProcessEnv = process.env): BootEnv {
  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  const masterKey = (env.MASTER_KEY ?? "").trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is not set (PostgreSQL connection string).");
  if (masterKey.length < 32) throw new Error("MASTER_KEY must be at least 32 characters. It encrypts secrets and WhatsApp logins; keep a copy outside the server.");
  return { databaseUrl, masterKey, port: Number(env.PORT) || 3100, host: env.HOST || "0.0.0.0" };
}
