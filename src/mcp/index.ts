/**
 * Community Hub MCP server (stdio). It lets an AI assistant plan and draft posts through the public API with an API key.
 *
 *   HUB_URL=https://hub.example.com HUB_API_KEY=ch_... node dist/mcp/index.js
 *
 * An assistant can read numbers, groups and posts and save DRAFTS. Scheduling is a separate tool that needs a key with the posts:schedule scope:
 * give an assistant a drafts-only key and a person approves in the dashboard, or give it the scope on purpose.
 * These two variables belong to the MCP client (Claude, Cursor ...), not to the Community Hub server.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const base = (process.env.HUB_URL ?? "").replace(/\/+$/, "");
const key = process.env.HUB_API_KEY ?? "";

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  if (!base || !key) throw new Error("Set HUB_URL and HUB_API_KEY for this MCP server.");
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json: unknown = text;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  if (!res.ok) throw new Error(typeof json === "object" && json && "error" in json ? String((json as { error: unknown }).error) : `HTTP ${res.status}`);
  return json;
}

const out = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const iso = z.string().describe("ISO date and time with a zone, for example 2026-11-02T10:00:00+05:30");

const server = new McpServer({ name: "community-hub", version: "0.1.0" });

server.registerTool("list_numbers", { description: "WhatsApp numbers this key may use, with status." }, async () => out(await call("GET", "/accounts")));

server.registerTool("list_groups", { description: "Groups of a number and whether posting is switched on for each.", inputSchema: { account: z.string().optional(), enabledOnly: z.boolean().optional() } },
  async ({ account, enabledOnly }) => out(await call("GET", `/groups?${new URLSearchParams({ ...(account ? { account } : {}), ...(enabledOnly ? { enabled: "true" } : {}) })}`)));

server.registerTool("list_posts", { description: "Posts with status (draft, scheduled, sent, failed, missed, cancelled), group, time and results.", inputSchema: { account: z.string().optional(), status: z.string().optional(), from: iso.optional(), to: iso.optional(), limit: z.number().int().min(1).max(500).optional() } },
  async (a) => out(await call("GET", `/posts?${new URLSearchParams(Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`)));

server.registerTool("create_draft", { description: "Save a DRAFT post (or poll) for one or more groups at one or more times. Nothing is sent. Use kind poll with the question as body and pollOptions.",
  inputSchema: { account: z.string(), groups: z.array(z.string()).min(1), body: z.string(), sendAt: z.union([iso, z.array(iso)]), kind: z.enum(["text", "poll"]).optional(), pollOptions: z.array(z.string()).optional(), pollMulti: z.boolean().optional() } },
  async (a) => out(await call("POST", "/posts", { ...a, schedule: false })));

server.registerTool("schedule_post", { description: "Approve a draft so it WILL be sent to the real WhatsApp group at its time. Only call this after the person has read the draft and said to schedule it. Needs the posts:schedule scope.", inputSchema: { id: z.string() } },
  async ({ id }) => out(await call("POST", `/posts/${id}/schedule`)));

server.registerTool("cancel_post", { description: "Cancel a draft or scheduled post.", inputSchema: { id: z.string() } }, async ({ id }) => out(await call("POST", `/posts/${id}/cancel`)));

server.registerTool("delete_post", { description: "Delete a post that is not being sent.", inputSchema: { id: z.string() } }, async ({ id }) => out(await call("DELETE", `/posts/${id}`)));

await server.connect(new StdioServerTransport());
