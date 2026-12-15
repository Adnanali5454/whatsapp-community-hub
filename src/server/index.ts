import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { closeDb } from "./db";
import { runMigrations } from "./db/migrate";
import { bootEnv } from "./env";
import { VERSION } from "./version";

async function main() {
  const env = bootEnv();
  await runMigrations();
  const app = createApp();
  const server = serve({ fetch: app.fetch, port: env.port, hostname: env.host }, (info) => console.log(`[api] Community Hub ${VERSION} listening on :${info.port}`));
  const stop = async () => { server.close(); await closeDb(); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => { console.error("[api] failed to start:", e instanceof Error ? e.message : e); process.exit(1); });
