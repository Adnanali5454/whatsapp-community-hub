import { createHmac } from "node:crypto";
import { and, eq, lte } from "drizzle-orm";
import { decrypt } from "../server/crypto";
import { db } from "../server/db";
import { webhookDeliveries, webhooks } from "../server/db/schema";
import { getSettings } from "../server/settings";
import { assertPublicUrl } from "../server/ssrf";

/** Sign a payload the way receivers verify it: `sha256=` + HMAC-SHA256 of the raw body with the webhook secret. */
export const signBody = (secret: string, body: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/** Deliver queued webhook events, with exponential back-off. Returns how many were attempted. */
export async function deliverWebhooks(now = new Date(), fetchImpl: typeof fetch = fetch): Promise<number> {
  const s = await getSettings();
  const timeout = Number(s.webhook_timeout_seconds) * 1000;
  const maxAttempts = Number(s.webhook_max_attempts);
  const due = await db().select().from(webhookDeliveries).where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, now))).limit(25);
  for (const d of due) {
    const [hook] = await db().select().from(webhooks).where(eq(webhooks.id, d.webhookId)).limit(1);
    if (!hook || !hook.active) { await db().update(webhookDeliveries).set({ status: "failed", lastError: "The webhook was removed or switched off." }).where(eq(webhookDeliveries.id, d.id)); continue; }
    const body = JSON.stringify(d.payload);
    let code: number | null = null, error = "";
    try {
      await assertPublicUrl(hook.url, !!s.webhook_allow_private);
      const secret = hook.secret ? decrypt(hook.secret) : "";
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      try {
        const res = await fetchImpl(hook.url, {
          method: "POST", signal: ctl.signal, redirect: "error",
          headers: { "content-type": "application/json", "user-agent": "CommunityHub-Webhook/1", "x-hub-event": d.event, "x-hub-delivery": String(d.id), ...(secret ? { "x-hub-signature": signBody(secret, body) } : {}) },
          body,
        });
        code = res.status;
        if (!res.ok) error = `The receiver answered ${res.status}.`;
      } finally { clearTimeout(timer); }
    } catch (e) { error = (e as Error).name === "AbortError" ? "The receiver did not answer in time." : (e as Error).message.slice(0, 200); }
    const attempts = d.attempts + 1;
    if (!error) {
      await db().update(webhookDeliveries).set({ status: "delivered", attempts, lastCode: code, lastError: "", deliveredAt: now }).where(eq(webhookDeliveries.id, d.id));
      await db().update(webhooks).set({ lastStatus: `ok ${code} at ${now.toISOString()}` }).where(eq(webhooks.id, hook.id));
    } else {
      const failed = attempts >= maxAttempts;
      await db().update(webhookDeliveries).set({ status: failed ? "failed" : "pending", attempts, lastCode: code, lastError: error, nextAttemptAt: new Date(now.getTime() + Math.min(2 ** attempts * 30_000, 6 * 3_600_000)) }).where(eq(webhookDeliveries.id, d.id));
      await db().update(webhooks).set({ lastStatus: `${failed ? "failed" : "retrying"}: ${error}` }).where(eq(webhooks.id, hook.id));
    }
  }
  return due.length;
}
