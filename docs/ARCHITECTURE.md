# Architecture

```
 browser (React app)  --->  API process (Hono)  --->  PostgreSQL  <---  Worker process
                              sign-in, roles,            all state          WhatsApp connections (Baileys),
                              settings, REST API,                           scheduler and safety engine,
                              analytics queries                             webhook delivery, retention
```

The API and the worker never call each other. They share the database:

| Row | Written by | Read by | Meaning |
|---|---|---|---|
| `accounts.want_connected`, `pair_phone` | API | worker | connect, or log out and forget the login |
| `accounts.qr`, `pair_code`, `status` | worker | API / browser | the code to scan, and the connection state |
| `posts` (`status = scheduled`, `send_at`) | API | worker | what to send, and when |
| `posts.status`, `delivery`, `wa_message_id` | worker | API | what happened |
| `groups`, `group_daily` | worker (sync, counters) | API | audience and activity |
| `webhook_deliveries` | API and worker | worker | queued events, delivered with retries |
| `settings` | API (admin panel) | both, cached 5 s | every option of the platform |
| `worker_heartbeat` | worker | API | shown in System and the top banner |

Run exactly **one** worker per database.

## Code map

- `src/shared`: the settings registry (`settings.ts`, which also builds the admin form) and time-zone helpers used by the server and the browser.
- `src/server`: `app.ts` (routes), `auth.ts` (sessions, API keys), `posts.ts` (rules shared by the web app, the public API and MCP), `analytics.ts`, `settings.ts`, `ai.ts`, `mail.ts`, `events.ts`, `routes/*`, `db/schema.ts`.
- `src/worker`: `engine.ts` (connections, sending, safety), `safety.ts` (pure rules), `baileys.ts` (the real WhatsApp connection), `transport.ts` (the interface the engine uses, so tests run on a fake), `webhooks.ts`.
- `src/web`: the React app. `src/mcp`: the MCP server, which only talks to the public API.
- `tests`: engine tests drive the whole worker against a fake WhatsApp; API tests drive every route.

## Decisions worth knowing

- **Settings are data, not environment.** The registry in `src/shared/settings.ts` is the single list: the admin panel, validation, defaults and docs come from it. Secrets are AES-256-GCM encrypted with a key derived from `MASTER_KEY` and are never returned by the API.
- **The WhatsApp login is a credential.** It is stored encrypted in `account_sessions`, never returned by any route, and removed when a number is logged out or deleted.
- **Scheduling is approval.** A post is a draft until someone schedules it. The public API and MCP create drafts unless the key has the `posts:schedule` scope.
- **A refusal is not a send.** The engine marks a post sent when it is handed to WhatsApp, but only a positive acknowledgement resets the number's error streak; a refusal fails the post and counts toward the automatic pause.
- **Late is missed.** A post that is later than the grace period (default one hour, counted from the end of quiet hours) is marked Missed rather than going out at the wrong time.
- **Times are stored in UTC and shown in the platform time zone** (Settings, General). Plans are computed in that time zone, including across daylight saving changes.
