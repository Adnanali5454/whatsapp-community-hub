import { eq, sql } from "drizzle-orm";
import { hashPassword, temporaryPassword } from "../crypto";
import { dropUserSessions } from "../auth";
import { closeDb, db } from "./index";
import { users } from "./schema";

/**
 * Break-glass for the host: set a new temporary password for a person (and unlock and re-enable them) when nobody can sign in to do it in the panel.
 *   docker compose exec api node dist/server/db/reset-password.js owner@company.com
 * The person must choose a new password at the next sign-in. Run only on the server; it needs the same environment as the app.
 */
const email = (process.argv[2] ?? "").trim().toLowerCase();
if (!email) { console.error("usage: reset-password.js <email>"); process.exit(1); }
const password = temporaryPassword();
const [u] = await db().update(users).set({ passwordHash: hashPassword(password), mustChangePassword: true, failedLogins: 0, lockedUntil: null, active: true }).where(sql`lower(${users.email}) = ${email}`).returning({ id: users.id, role: users.role });
if (!u) { console.error(`No person with the email ${email}.`); await closeDb(); process.exit(1); }
await dropUserSessions(u.id);
console.log(`New temporary password for ${email} (${u.role}): ${password}`);
console.log("They must choose a new password when they sign in. Share this privately.");
await closeDb();
void eq;
