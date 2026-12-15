import { Hono } from "hono";
import { z } from "zod";
import { audit } from "../audit";
import { requireRole } from "../auth";
import { body, HttpError, query, type Env } from "../http";
import { getSetting, listSettings, resetSetting, SettingError, settingHistory, updateSettings } from "../settings";
import { SETTING_GROUPS } from "../../shared/settings";
import { sendEmail } from "../mail";
import { aiPing } from "../ai";

export const settingsRoutes = new Hono<Env>();
settingsRoutes.use("*", requireRole("admin"));

settingsRoutes.get("/", async (c) => c.json({ groups: SETTING_GROUPS, settings: await listSettings() }));

settingsRoutes.put("/", async (c) => {
  const input = await body(c, z.object({ changes: z.record(z.string(), z.unknown()), clear: z.array(z.string()).default([]) }));
  try {
    const changed = await updateSettings(input.changes, c.get("user")!.email, input.clear);
    if (changed.length) await audit(c, "settings.update", changed.join(","), { keys: changed });
    return c.json({ changed });
  } catch (e) {
    if (e instanceof SettingError) throw new HttpError(422, e.message, "invalid");
    throw e;
  }
});

settingsRoutes.post("/reset", async (c) => {
  const { key } = await body(c, z.object({ key: z.string() }));
  try { await resetSetting(key, c.get("user")!.email); } catch (e) { if (e instanceof SettingError) throw new HttpError(422, e.message, "invalid"); throw e; }
  await audit(c, "settings.reset", key);
  return c.json({ ok: true });
});

settingsRoutes.get("/history", async (c) => {
  const { key } = query(c, z.object({ key: z.string() }));
  return c.json({ history: await settingHistory(key) });
});

settingsRoutes.post("/test-email", async (c) => {
  const to = (await body(c, z.object({ to: z.string().email() }))).to;
  try {
    await sendEmail(to, `${await getSetting("app_name")}: test email`, "This is a test email from the admin panel. If you can read it, email is set up correctly.");
    return c.json({ ok: true });
  } catch (e) { throw new HttpError(502, `Email failed: ${(e as Error).message}`, "email_failed"); }
});

settingsRoutes.post("/test-ai", async (c) => {
  try { return c.json({ ok: true, ...(await aiPing()) }); } catch (e) { throw new HttpError(502, `AI service failed: ${(e as Error).message}`, "ai_failed"); }
});
