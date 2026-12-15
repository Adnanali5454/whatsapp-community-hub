import { db } from "./db";
import { auditLog } from "./db/schema";
import type { Ctx } from "./http";

/** Record who did what. Never put secrets or message text in `detail`. */
export async function audit(c: Ctx | null, action: string, target = "", detail: Record<string, unknown> = {}, actor?: { id?: string; email?: string }) {
  const u = c?.get("user");
  const key = c?.get("apiKey");
  try {
    await db().insert(auditLog).values({
      userId: actor?.id ?? u?.id ?? null,
      userEmail: actor?.email ?? u?.email ?? (key ? `api:${key.name}` : ""),
      action, target, detail, ip: c?.get("ip") ?? "",
    });
  } catch (e) {
    console.error("[audit] could not write", action, (e as Error).message);
  }
}
