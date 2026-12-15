import { desc, eq } from "drizzle-orm";
import { SETTINGS, SETTING_MAP, type SettingDef } from "../shared/settings";
import { decrypt, encrypt } from "./crypto";
import { db } from "./db";
import { settings, settingsHistory } from "./db/schema";

const TTL_MS = 5000;
let cache: { at: number; values: Map<string, string> } | null = null;

async function load(): Promise<Map<string, string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.values;
  const rows = await db().select().from(settings);
  cache = { at: Date.now(), values: new Map(rows.map((r) => [r.key, r.value])) };
  return cache.values;
}

export const invalidateSettings = () => { cache = null; };

function parse(def: SettingDef, raw: string | undefined): string | number | boolean {
  if (raw === undefined) return def.default;
  if (def.type === "number") { const n = Number(raw); return Number.isFinite(n) ? n : def.default; }
  if (def.type === "boolean") return raw === "true";
  if (def.secret) { try { return decrypt(raw); } catch { return ""; } }
  return raw;
}

/** A setting's current value (the registry default when nothing was saved). Secrets are decrypted: never return these to the browser. */
export async function getSetting<T extends string | number | boolean = string>(key: string): Promise<T> {
  const def = SETTING_MAP.get(key);
  if (!def) throw new Error(`Unknown setting ${key}`);
  return parse(def, (await load()).get(key)) as T;
}

export async function getSettings(): Promise<Record<string, string | number | boolean>> {
  const values = await load();
  return Object.fromEntries(SETTINGS.map((d) => [d.key, parse(d, values.get(d.key))]));
}

export interface SettingView extends Omit<SettingDef, "default"> {
  default: string | number | boolean;
  value: string | number | boolean;
  /** secrets: whether a value is saved (the value itself is never sent) */
  hasValue: boolean;
  changed: boolean;
}

/** All settings for the admin panel. Secret values are never included. */
export async function listSettings(): Promise<SettingView[]> {
  const values = await load();
  return SETTINGS.map((d) => {
    const raw = values.get(d.key);
    const value = d.secret ? "" : parse(d, raw);
    return { ...d, value, hasValue: d.secret ? !!raw : raw !== undefined, changed: raw !== undefined && String(parse(d, raw)) !== String(d.default) };
  });
}

export class SettingError extends Error {}

/** Validate one incoming value against its definition and return the string to store. */
function normalise(def: SettingDef, input: unknown): string {
  if (def.type === "boolean") {
    if (typeof input === "boolean") return String(input);
    if (input === "true" || input === "false") return input;
    throw new SettingError(`${def.label}: choose on or off.`);
  }
  if (def.type === "number") {
    const n = typeof input === "number" ? input : Number(String(input).trim());
    if (!Number.isFinite(n)) throw new SettingError(`${def.label}: enter a number.`);
    if (def.min !== undefined && n < def.min) throw new SettingError(`${def.label}: at least ${def.min}.`);
    if (def.max !== undefined && n > def.max) throw new SettingError(`${def.label}: at most ${def.max}.`);
    return String(n);
  }
  const v = String(input ?? "").trim();
  if (def.type === "select") {
    if (!def.options?.includes(v)) throw new SettingError(`${def.label}: choose one of ${def.options?.join(", ")}.`);
    return v;
  }
  if (def.type === "time") {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new SettingError(`${def.label}: use HH:MM, for example 07:30.`);
    return v;
  }
  if (def.type === "list") return v.split(",").map((x) => x.trim()).filter(Boolean).join(",");
  if (def.key === "timezone") {
    try { new Intl.DateTimeFormat("en", { timeZone: v }); } catch { throw new SettingError("Time zone: not a valid IANA name, for example Asia/Kolkata."); }
  }
  if (def.key === "base_url" && v && !/^https?:\/\/[^\s]+$/.test(v)) throw new SettingError("Public address: start with http:// or https://.");
  if (def.key === "ai_base_url" && v && !/^https?:\/\/[^\s]+$/.test(v)) throw new SettingError("AI service address: start with http:// or https://.");
  return v;
}

const maskForHistory = (def: SettingDef, v: string) => (def.secret ? (v ? "(set)" : "(empty)") : v);

/**
 * Save changes. Secrets: an empty string keeps the saved value; pass the key in `clear` to remove it. Unchanged values are skipped.
 * Returns the keys that changed.
 */
export async function updateSettings(changes: Record<string, unknown>, by: string, clear: string[] = []): Promise<string[]> {
  const current = await load();
  const toWrite: Array<{ def: SettingDef; value: string; old: string }> = [];
  for (const [key, input] of Object.entries(changes)) {
    const def = SETTING_MAP.get(key);
    if (!def) throw new SettingError(`Unknown setting: ${key}`);
    if (def.secret) {
      if (clear.includes(key)) { toWrite.push({ def, value: "", old: current.get(key) ?? "" }); continue; }
      if (String(input ?? "") === "") continue;
      toWrite.push({ def, value: encrypt(String(input)), old: current.get(key) ?? "" });
      continue;
    }
    const value = normalise(def, input);
    const old = current.get(key);
    if (old === value || (old === undefined && String(def.default) === value)) continue;
    toWrite.push({ def, value, old: old ?? String(def.default) });
  }
  const cross = (k: string) => { const w = toWrite.find((x) => x.def.key === k); return w ? Number(w.value) : Number(parse(SETTING_MAP.get(k)!, current.get(k))); };
  if (cross("min_gap_seconds") > cross("max_gap_seconds")) throw new SettingError("The shortest wait between sends cannot be longer than the longest.");
  if (!toWrite.length) return [];
  await db().transaction(async (tx) => {
    for (const w of toWrite) {
      if (w.def.secret && w.value === "") await tx.delete(settings).where(eq(settings.key, w.def.key));
      else await tx.insert(settings).values({ key: w.def.key, value: w.value, updatedBy: by }).onConflictDoUpdate({ target: settings.key, set: { value: w.value, updatedBy: by, updatedAt: new Date() } });
      await tx.insert(settingsHistory).values({ key: w.def.key, oldValue: maskForHistory(w.def, w.old), newValue: maskForHistory(w.def, w.value), changedBy: by });
    }
  });
  invalidateSettings();
  return toWrite.map((w) => w.def.key);
}

export async function settingHistory(key: string, limit = 50) {
  return db().select().from(settingsHistory).where(eq(settingsHistory.key, key)).orderBy(desc(settingsHistory.at)).limit(limit);
}

/** Put one setting back to its default. */
export async function resetSetting(key: string, by: string) {
  const def = SETTING_MAP.get(key);
  if (!def) throw new SettingError(`Unknown setting: ${key}`);
  const current = (await load()).get(key);
  if (current === undefined) return;
  await db().delete(settings).where(eq(settings.key, key));
  await db().insert(settingsHistory).values({ key, oldValue: maskForHistory(def, current), newValue: "(default)", changedBy: by });
  invalidateSettings();
}
