import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "./db";
import { auditLog, posts, postEvents, sessions, webhookDeliveries } from "./db/schema";
import { getSetting } from "./settings";

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

/** Remove old rows according to Settings > Retention. 0 means keep forever. Returns how many rows went from each table. */
export async function runRetention(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const audit = await getSetting<number>("retention_audit_days");
  const events = await getSetting<number>("retention_events_days");
  const hooks = await getSetting<number>("retention_webhook_days");
  const sent = await getSetting<number>("retention_sent_posts_days");
  if (audit > 0) out.audit_log = (await db().delete(auditLog).where(lt(auditLog.at, ago(audit))).returning({ id: auditLog.id })).length;
  if (events > 0) out.post_events = (await db().delete(postEvents).where(lt(postEvents.at, ago(events))).returning({ id: postEvents.id })).length;
  if (hooks > 0) out.webhook_deliveries = (await db().delete(webhookDeliveries).where(and(lt(webhookDeliveries.createdAt, ago(hooks)), inArray(webhookDeliveries.status, ["delivered", "failed"]))).returning({ id: webhookDeliveries.id })).length;
  if (sent > 0) out.posts = (await db().delete(posts).where(and(eq(posts.status, "sent"), lt(posts.sentAt, ago(sent)))).returning({ id: posts.id })).length;
  out.sessions = (await db().delete(sessions).where(lt(sessions.expiresAt, new Date())).returning({ id: sessions.tokenHash })).length;
  return out;
}
