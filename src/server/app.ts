import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { identify } from "./auth";
import { HttpError, type Env } from "./http";
import { accountRoutes, groupRoutes } from "./routes/accounts";
import { analyticsRoutes } from "./routes/analytics";
import { authRoutes } from "./routes/auth";
import { aiRoutes, mediaRoutes, templateRoutes } from "./routes/content";
import { apiKeyRoutes, webhookRoutes } from "./routes/integrations";
import { postRoutes } from "./routes/posts";
import { v1Routes } from "./routes/v1";
import { settingsRoutes } from "./routes/settings";
import { healthRoutes, systemRoutes } from "./routes/system";
import { directoryRoutes, userRoutes } from "./routes/users";

export function createApp(webDir = path.resolve(process.cwd(), "dist/web")) {
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code }, err.status);
    console.error("[api]", c.req.method, c.req.path, err);
    return c.json({ error: "Something went wrong on the server.", code: "internal" }, 500);
  });

  app.use("/api/*", identify);
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.route("/api", healthRoutes);
  app.route("/api", authRoutes);
  app.route("/api/users", userRoutes);
  app.route("/api/directory", directoryRoutes);
  app.route("/api/settings", settingsRoutes);
  app.route("/api/system", systemRoutes);
  app.route("/api/accounts", accountRoutes);
  app.route("/api/groups", groupRoutes);
  app.route("/api/posts", postRoutes);
  app.route("/api/media", mediaRoutes);
  app.route("/api/templates", templateRoutes);
  app.route("/api/ai", aiRoutes);
  app.route("/api/analytics", analyticsRoutes);
  app.route("/api/api-keys", apiKeyRoutes);
  app.route("/api/webhooks", webhookRoutes);
  app.route("/api/v1", v1Routes);

  app.all("/api/*", (c) => c.json({ error: "Not found.", code: "not_found" }, 404));

  // the web app (built by `npm run build`); any other path serves index.html so client-side routes work
  if (fs.existsSync(path.join(webDir, "index.html"))) {
    const rel = path.relative(process.cwd(), webDir) || ".";
    app.use("/assets/*", serveStatic({ root: rel }));
    app.get("*", serveStatic({ root: rel, path: "index.html" }));
  }
  return app;
}
