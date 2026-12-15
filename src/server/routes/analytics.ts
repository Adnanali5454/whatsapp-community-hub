import { Hono } from "hono";
import { z } from "zod";
import { audienceSeries, groupStats, heatmap, overview, topPosts } from "../analytics";
import { requireRole } from "../auth";
import { query, type Env } from "../http";

export const analyticsRoutes = new Hono<Env>();
analyticsRoutes.use("*", requireRole("viewer"));

const scopeQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30), account: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(50).optional() });
const scope = (c: Parameters<typeof query>[0]) => { const q = query(c, scopeQuery); return { user: c.get("user")!, days: q.days, accountId: q.account, limit: q.limit }; };

analyticsRoutes.get("/overview", async (c) => c.json(await overview(scope(c))));
analyticsRoutes.get("/heatmap", async (c) => c.json(await heatmap(scope(c))));
analyticsRoutes.get("/groups", async (c) => c.json({ groups: await groupStats(scope(c)) }));
analyticsRoutes.get("/audience", async (c) => c.json({ series: await audienceSeries(scope(c)) }));
analyticsRoutes.get("/top-posts", async (c) => { const s = scope(c); return c.json({ posts: await topPosts(s, s.limit ?? 10) }); });
