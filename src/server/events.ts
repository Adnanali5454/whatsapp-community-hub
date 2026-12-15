import { sql } from "drizzle-orm";
import { db } from "./db";
import { webhookDeliveries, webhooks } from "./db/schema";

export const EVENT_NAMES = [
  "post.sent", "post.failed", "post.missed", "post.delivered", "post.read",
  "account.connected", "account.disconnected", "account.logged_out", "account.paused",
  "group.synced", "webhook.test",
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

/** Queue an event for every active webhook that listens to it. Delivery (with retries) is the worker's job. Never throws. */
export async function emitEvent(event: EventName, data: Record<string, unknown>): Promise<void> {
  try {
    const hooks = await db().select({ id: webhooks.id }).from(webhooks).where(sql`${webhooks.active} and (${event} = any(${webhooks.events}) or '*' = any(${webhooks.events}))`);
    if (!hooks.length) return;
    const payload = { event, at: new Date().toISOString(), data };
    await db().insert(webhookDeliveries).values(hooks.map((h) => ({ webhookId: h.id, event, payload })));
  } catch (e) {
    console.error("[events] could not queue", event, (e as Error).message);
  }
}
