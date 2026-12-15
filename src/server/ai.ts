import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "./db";
import { auditLog } from "./db/schema";
import { HttpError } from "./http";
import { getSetting } from "./settings";

interface Msg { role: "system" | "user" | "assistant"; content: string }

async function chat(messages: Msg[], maxTokens: number, temperature?: number): Promise<{ text: string; model: string }> {
  if (!(await getSetting<boolean>("ai_enabled"))) throw new HttpError(503, "AI drafting is switched off in Settings.", "ai_off");
  const key = await getSetting<string>("ai_api_key");
  if (!key) throw new HttpError(503, "No AI key is saved in Settings.", "ai_not_configured");
  const base = (await getSetting<string>("ai_base_url")).replace(/\/+$/, "");
  const model = await getSetting<string>("ai_model");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60_000);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST", signal: ctl.signal, headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature: temperature ?? (await getSetting<number>("ai_temperature")), store: false }),
    });
    const raw = await res.text();
    let json: any = null;
    try { json = JSON.parse(raw); } catch { /* not JSON */ }
    if (!res.ok) {
      // never echo the provider's text: it can contain key fragments
      const code = String(json?.error?.code ?? res.status);
      throw new HttpError(res.status === 401 || res.status === 403 ? 503 : 502, res.status === 401 || res.status === 403 ? "The AI service refused the key." : `The AI service answered with an error (${code}).`, "ai_failed");
    }
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new HttpError(502, "The AI service returned no text.", "ai_failed");
    return { text, model: String(json?.model ?? model) };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, (e as Error).name === "AbortError" ? "The AI service took too long." : "Could not reach the AI service.", "ai_failed");
  } finally { clearTimeout(timer); }
}

export async function aiPing(): Promise<{ model: string }> {
  const r = await chat([{ role: "user", content: "Reply with the single word: ok" }], 5, 0);
  return { model: r.model };
}

async function checkQuota(userId: string, email: string) {
  const limit = await getSetting<number>("ai_daily_limit_per_user");
  const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(auditLog)
    .where(and(eq(auditLog.userEmail, email), eq(auditLog.action, "ai.request"), gt(auditLog.at, new Date(Date.now() - 86_400_000))));
  void userId;
  if (n >= limit) throw new HttpError(429, `You used today's AI limit (${limit} requests). Try again tomorrow.`, "ai_quota");
}

function parseArray(text: string): string[] {
  const cleaned = text.replace(/^```(?:json)?/i, "").replace(/```\s*$/, "").trim();
  let arr: unknown;
  try { arr = JSON.parse(cleaned); } catch { const m = /\[[\s\S]*\]/.exec(cleaned); try { arr = m ? JSON.parse(m[0]) : null; } catch { arr = null; } }
  if (!Array.isArray(arr)) return [];
  return arr.map((x) => String(x).replace(/—|–/g, "-").trim()).filter((x) => x && x.length <= 4000);
}

export async function aiDraft(user: { id: string; email: string }, args: { brief: string; count: number; tone?: string; language?: string }): Promise<string[]> {
  const brief = args.brief.trim().slice(0, 2000);
  if (brief.length < 20) throw new HttpError(422, "Describe the community, who is in it and what to post about (a couple of sentences).", "invalid");
  const maxDrafts = await getSetting<number>("ai_max_drafts");
  const count = Math.min(Math.max(Math.floor(args.count) || 7, 1), maxDrafts);
  await checkQuota(user.id, user.email);
  const system = await getSetting<string>("ai_system_prompt");
  const out: string[] = [];
  while (out.length < count) {
    const n = Math.min(10, count - out.length);
    const r = await chat([
      { role: "system", content: system },
      { role: "user", content: `Community brief:\n${brief}\n\nTone: ${(args.tone || "friendly and clear").slice(0, 60)}\nLanguage: ${(args.language || "English").slice(0, 40)}\n${out.length ? `Already written (do not repeat these ideas):\n${out.slice(-6).map((x) => `- ${x.slice(0, 80)}`).join("\n")}\n` : ""}Write ${n} different posts.` },
    ], 2500);
    const items = parseArray(r.text);
    if (!items.length) throw new HttpError(502, "The AI did not return usable posts. Try again.", "ai_failed");
    out.push(...items.slice(0, n));
  }
  return out;
}

/** Rewrite one post into several wordings with the same meaning, so a campaign does not send identical text everywhere. */
export async function aiVariations(user: { id: string; email: string }, text: string, count: number): Promise<string[]> {
  await checkQuota(user.id, user.email);
  const n = Math.min(Math.max(Math.floor(count) || 3, 1), 12);
  const r = await chat([
    { role: "system", content: "Rewrite the given WhatsApp post in different wording, keeping every fact, date, number and link exactly. Reply with ONLY a JSON array of strings. No markdown. Do not use em dashes." },
    { role: "user", content: `Original post:\n${text.slice(0, 3000)}\n\nWrite ${n} variations.` },
  ], 2500, 0.9);
  const items = parseArray(r.text);
  if (!items.length) throw new HttpError(502, "The AI did not return usable variations. Try again.", "ai_failed");
  return items.slice(0, n);
}
