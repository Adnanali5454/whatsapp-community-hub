/**
 * Community Hub worker: WhatsApp connections, scheduled sending, webhook delivery and housekeeping.
 * Run exactly ONE instance per database (docker compose service `worker`).
 */
import { bootEnv } from "../server/env";
import { closeDb } from "../server/db";
import { runRetention } from "../server/retention";
import { baileysFactory, quietSignalLogs } from "./baileys";
import { Engine } from "./engine";
import { deliverWebhooks } from "./webhooks";

async function waitForDatabase() {
  const { db } = await import("../server/db");
  const { sql } = await import("drizzle-orm");
  for (let i = 0; i < 60; i++) {
    try { await db().execute(sql`select 1 from accounts limit 1`); return; } catch { await new Promise((r) => setTimeout(r, 2000)); }
  }
  throw new Error("The database is not ready: run the API first so it can apply the migrations.");
}

async function main() {
  bootEnv();
  quietSignalLogs();
  await waitForDatabase();
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.on("unhandledRejection", (e) => console.error("[worker] unhandled:", (e as Error)?.message ?? e)); // one bad connection must not stop the others

  const engine = new Engine({ factory: baileysFactory });

  const hooks = setInterval(() => { void deliverWebhooks().catch((e) => console.error("[worker] webhooks:", e.message)); }, 5000);
  const housekeeping = setInterval(() => { void runRetention().catch((e) => console.error("[worker] retention:", e.message)); }, 6 * 3_600_000);
  void runRetention().catch(() => {});

  await engine.start(ctl.signal);
  clearInterval(hooks);
  clearInterval(housekeeping);
  await closeDb();
}

main().catch((e) => { console.error("[worker] failed:", e instanceof Error ? e.message : e); process.exit(1); });
