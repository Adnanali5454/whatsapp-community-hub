import { closeDb } from "./index";
import { runMigrations } from "./migrate";

/** `npm run db:migrate`: apply migrations and exit. */
runMigrations().then(() => { console.log("migrations applied"); return closeDb(); }).catch((e) => { console.error(e); process.exit(1); });
