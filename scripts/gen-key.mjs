/** Prints a fresh MASTER_KEY: `node scripts/gen-key.mjs`. Keep a copy outside the server. */
import { randomBytes } from "node:crypto";
console.log(randomBytes(48).toString("base64url"));
