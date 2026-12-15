import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { bootEnv } from "./env";

let cachedKey: Buffer | null = null;
const key = () => (cachedKey ??= createHash("sha256").update(`community-hub:v1:${bootEnv().masterKey}`).digest());

/** Reset the derived key (tests change MASTER_KEY between cases). */
export const resetKeyCache = () => { cachedKey = null; };

export const isEncrypted = (v: string) => v.startsWith("enc:v1:");

/** AES-256-GCM; the result is `enc:v1:<iv>:<tag>:<ciphertext>` (base64). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `enc:v1:${iv.toString("base64")}:${c.getAuthTag().toString("base64")}:${ct.toString("base64")}`;
}

export function decrypt(value: string): string {
  if (!isEncrypted(value)) return value;
  const [, , ivB, tagB, ctB] = value.split(":");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(ivB, "base64"));
  d.setAuthTag(Buffer.from(tagB, "base64"));
  return Buffer.concat([d.update(Buffer.from(ctB, "base64")), d.final()]).toString("utf8");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** scrypt password hash: `scrypt$N$r$p$salt$hash` */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const N = 16384, r = 8, p = 1;
  const h = scryptSync(password, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${h.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, N, r, p, saltB, hashB] = stored.split("$");
  if (scheme !== "scrypt") return false;
  const expected = Buffer.from(hashB, "base64");
  const got = scryptSync(password, Buffer.from(saltB, "base64"), expected.length, { N: +N, r: +r, p: +p });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** A readable one-time password for resets and new users. */
export function temporaryPassword(): string {
  const words = ["amber", "birch", "cedar", "delta", "ember", "fjord", "grove", "harbor", "iris", "jade", "kelp", "lotus", "maple", "nova", "opal", "pine"];
  const w = () => words[randomBytes(1)[0] % words.length];
  return `${w()}-${w()}-${randomBytes(3).readUIntBE(0, 3) % 900 + 100}-${randomToken(3)}`;
}
