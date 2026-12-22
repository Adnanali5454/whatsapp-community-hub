<p align="center">
  <img src="docs/assets/banner.svg" alt="Community Hub" width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-14b8a6.svg"></a>
  <img alt="Node 22" src="https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white">
  <img alt="Hono" src="https://img.shields.io/badge/API-Hono-E36002">
  <img alt="React 19" src="https://img.shields.io/badge/UI-React%2019-61DAFB?logo=react&logoColor=black">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/db-PostgreSQL-4169E1?logo=postgresql&logoColor=white">
  <img alt="MCP" src="https://img.shields.io/badge/AI-MCP%20server-8b5cf6">
  <img alt="Tests" src="https://img.shields.io/badge/tests-83%20passing-22c55e">
</p>

<h3 align="center">The scheduler, safety engine and analytics suite that WhatsApp communities never got.</h3>

<p align="center">
  Plan a month of posts in minutes, send them to many groups with human-like pacing, and see exactly what landed.
  Self-hosted, multi-number, with a REST API, signed webhooks and an MCP server so your AI assistant can draft posts for review.
</p>

> [!WARNING]
> WhatsApp does not officially allow automated posting to communities. Community Hub uses the WhatsApp Web protocol (the same
> approach as WAHA and Evolution API), and **a number can be restricted or banned**. Read [docs/RISKS.md](docs/RISKS.md) before
> linking a number, and always use a dedicated one.

---

## See it in action

<p align="center">
  <img src="docs/assets/hero.png" alt="Community Hub hero" width="100%">
</p>

### Demo video

<p align="center">
  <a href="docs/assets/demo.mp4"><img src="docs/assets/demo.gif" alt="Community Hub demo: the dashboard, calendar, numbers and groups, library, analytics, settings and system pages" width="88%"></a>
  <br><sub>Screen recording (23 s). Click for the full-quality MP4. Tours the dashboard, calendar, numbers and groups, library, analytics, settings and system health.</sub>
</p>

### Animated walkthrough

<p align="center">
  <a href="docs/assets/walkthrough.mp4"><img src="docs/assets/walkthrough.gif" alt="Community Hub animated walkthrough" width="88%"></a>
  <br><sub>Feature walkthrough. Click for the MP4.</sub>
</p>

### Screenshots

<table>
<tr><td width="50%"><a href="docs/assets/01-dashboard.png"><img src="docs/assets/01-dashboard.png" alt="Dashboard"></a><br><b>Dashboard</b><br><sub>Today's posts, delivery and the health of every linked number.</sub></td><td width="50%"><a href="docs/assets/02-calendar.png"><img src="docs/assets/02-calendar.png" alt="Calendar"></a><br><b>Calendar</b><br><sub>A month of posts across groups; drag to move, plan many at once.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/03-numbers.png"><img src="docs/assets/03-numbers.png" alt="Numbers and groups"></a><br><b>Numbers and groups</b><br><sub>Linked numbers, their groups and which ones are switched on for posting.</sub></td><td width="50%"><a href="docs/assets/04-library.png"><img src="docs/assets/04-library.png" alt="Library"></a><br><b>Library</b><br><sub>Reusable messages, polls and media.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/05-analytics.png"><img src="docs/assets/05-analytics.png" alt="Analytics"></a><br><b>Analytics</b><br><sub>Delivery and read rates, best days and hours, audience growth.</sub></td><td width="50%"><a href="docs/assets/06-settings.png"><img src="docs/assets/06-settings.png" alt="Settings"></a><br><b>Settings</b><br><sub>About 60 settings, including safety limits, edited in the browser.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/07-activity.png"><img src="docs/assets/07-activity.png" alt="Activity log"></a><br><b>Activity log</b><br><sub>Who did what, and when.</sub></td><td width="50%"><a href="docs/assets/08-system.png"><img src="docs/assets/08-system.png" alt="System health"></a><br><b>System health</b><br><sub>Database, worker and queue status at a glance.</sub></td></tr>
</table>

### How it works

You plan posts on a calendar; the API stores them in PostgreSQL; a separate worker holds the WhatsApp connections, applies the safety engine, sends at the scheduled time and records delivery results that feed the analytics.

```mermaid
flowchart LR
  U[You: calendar, library, plans] --> API[API<br/>REST + OpenAPI]
  API --> DB[(PostgreSQL)]
  DB --> W[Worker<br/>scheduler]
  W --> S{Safety engine<br/>warm-up, quiet hours,<br/>limits, duplicate guard}
  S -- allowed --> WA[WhatsApp via Baileys]
  S -- blocked --> Q[Held or marked Missed]
  WA --> R[Delivery + read results]
  R --> DB
  DB --> A[Analytics + webhooks]
```

<sub>All media above was captured from a local run against seeded dummy data (fake names, `example.com` addresses). No WhatsApp number is linked and the posting worker is not running, so nothing was sent (the app shows its 'posting service is not running' notice). The numbers, groups, 97 posts and delivery results come from the repository's own demo seed script with invented data.</sub>

## Table of contents

- [See it in action](#see-it-in-action)
- [Why Community Hub](#why-community-hub)
- [Features](#features)
- [Architecture](#architecture)
- [Quick start (Docker)](#quick-start-docker)
- [Development](#development)
- [Configuration](#configuration)
- [The safety engine](#the-safety-engine)
- [REST API](#rest-api)
- [Webhooks](#webhooks)
- [MCP server for AI assistants](#mcp-server-for-ai-assistants)
- [Security](#security)
- [Documentation](#documentation)
- [Known limits](#known-limits)
- [Roadmap](#roadmap)
- [License and credit](#license-and-credit)

---

## Why Community Hub

Meta's official Business Platform can message individuals with approved templates, but it **cannot post into existing
communities or groups**: there is no Communities API and no Channels API. Teams that run large WhatsApp communities end up
copy-pasting the same announcement into dozens of groups by hand, at odd hours, with no idea what was read.

Community Hub turns that into a calm, reviewable workflow: drafts, approval, a calendar, pacing that looks human, and real
delivery and read analytics. It never messages individuals and never adds people to groups.

## Features

| Area | What you get |
|---|---|
| **Calendar and planner** | Month calendar, queue with bulk actions, drag to move, "Plan many" (every day or chosen weekdays, once or twice a day, up to a year ahead), recurring series, sheet import, templates |
| **Content** | Text, images, videos, documents and polls, to one or many groups at once |
| **AI help** | Draft a month of posts from a short brief, and "rewrite in other words" so a campaign is never identical across groups. Works with any OpenAI-compatible endpoint. Nothing is sent without human approval |
| **Safety engine** | Warm-up for new numbers, random gaps and typing indicators, quiet hours, hourly, daily and per-group limits, duplicate guard, automatic pause after refusals, global emergency stop |
| **Analytics** | Posts sent, delivery and read rates, responses per post, best days and hours (heatmap), audience growth, per-group tables, poll results, top posts, failures with reasons, CSV export |
| **Multi-number** | Link several numbers by QR code or pairing code; each with its own groups, limits and status |
| **Control panel** | People and roles, about 60 settings (including secrets) edited in the browser with history, scoped API keys, webhooks with signed deliveries and retries, activity log, system health |
| **Integrations** | REST API with OpenAPI spec, webhooks, MCP server, SMTP notifications |
| **Data retention** | Configurable retention and purge; analytics store counts only, never message text or member numbers |

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React 19 + TanStack Query] --> API
  subgraph API["API process (Hono)"]
    A1[Sessions and roles]
    A2[Settings registry]
    A3[REST v1 + OpenAPI]
    A4[Analytics queries]
  end
  API <--> DB[(PostgreSQL<br/>all state)]
  W <--> DB
  subgraph W["Worker process"]
    W1[Baileys connections]
    W2[Scheduler + safety engine]
    W3[Webhook delivery + retries]
    W4[Retention jobs]
  end
  W1 <--> WA[WhatsApp Web protocol]
  MCP[MCP server] -->|API key| A3
```

The API and the worker **never call each other**; they coordinate through the database (desired state written by one side, observed
state by the other). Run exactly one worker per database. The WhatsApp transport sits behind an interface, so the whole engine is
tested against a fake. Full details in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

**Design decisions worth knowing**

- **Settings are data, not environment.** One registry (`src/shared/settings.ts`) drives the admin form, validation, defaults and docs.
- **The WhatsApp login is a credential.** Stored AES-256-GCM encrypted, never returned by any route, wiped on logout or delete.
- **Scheduling is approval.** A post is a draft until a person schedules it; API keys need the `posts:schedule` scope to approve.
- **A refusal is not a send.** Only a positive acknowledgement resets a number's error streak.
- **Late is missed.** Posts later than the grace period are marked Missed instead of going out at the wrong time.
- **UTC in storage, local time in the UI,** including plans that cross daylight-saving changes.

## Quick start (Docker)

New to this? Follow the [step-by-step guide](docs/STEP_BY_STEP.md). It starts from an empty computer.

```bash
git clone https://github.com/Adnanali5454/whatsapp-community-hub.git
cd whatsapp-community-hub
cp .env.example .env
node scripts/gen-key.mjs              # paste the output into MASTER_KEY in .env
docker compose up -d --build          # PostgreSQL, the web app + API, and the posting worker
```

1. Open http://localhost:3100 and create the owner account.
2. Go to **Numbers and groups → Add a number** and scan the QR code in WhatsApp (*Settings → Linked devices*), or use a pairing code.
3. Switch on the groups you want to post to.
4. Open the **Calendar**, draft a post, and schedule it.

Back up `MASTER_KEY` outside the server. Without it, saved secrets and linked numbers must be entered again.

## Development

```bash
npm ci
cp .env.example .env                  # point DATABASE_URL at a local PostgreSQL
npm run db:migrate
npm run dev                           # API :3100, worker, and the web app on :5173
npm run typecheck
npm test                              # needs a PostgreSQL database named commhub_test (see vitest.config.ts)
npm run build && npm run start:api    # production build; start:worker runs the worker
node scripts/smoke.mjs http://localhost:3100   # end-to-end check of a running stack
npx tsx --env-file=.env scripts/seed-demo.ts   # invented demo data for previews (never in production)
```

Project layout:

```
src/
  server/    Hono app, auth, sessions, API keys, posts rules, analytics, settings, AI, mail, events, SSRF guard
    routes/  accounts, analytics, auth, content, integrations, posts, settings, system, users, v1 (public API)
    db/      Drizzle schema, migrations runner, password reset CLI
  worker/    engine (connections, sending), safety rules, Baileys transport, webhooks
  web/       React app: Dashboard, Calendar, Library, Numbers, Analytics, admin pages
  mcp/       MCP server (talks only to the public API)
  shared/    settings registry, time-zone helpers
tests/       engine, safety, API, foundation and time suites (fake WhatsApp transport)
deploy/      Caddy and nginx examples, backup and restore scripts
```

## Configuration

Only two values come from the environment, because they are needed before the database can be read:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `MASTER_KEY` | 32+ random characters; derives the key that encrypts every secret and stored WhatsApp login |
| `PORT`, `HOST` | Optional, default `3100` and `0.0.0.0` |

Everything else (AI endpoint and key, limits, warm-up, quiet hours, time zone, SMTP, retention, branding) lives in
**Settings** in the admin panel, with a change history.

## The safety engine

| Guard | Default | Why |
|---|---|---|
| Warm-up | 3 posts/day on day one, rising to the normal limit over 14 days | New numbers that burst get flagged |
| Random gap between sends | 45 to 120 seconds | No machine-regular rhythm |
| Typing indicator | Shown before each message | Looks like a person |
| Per-group daily cap | 3 | Members should never feel spammed |
| Quiet hours | Nights in your time zone | Nothing goes out at 3 a.m. |
| Duplicate guard | Near-identical text to the same group within 24 h is refused | Use "Rewrite in other words" |
| Circuit breaker | Pause after 3 refusals in a row, owner emailed | Stop before a warning becomes a ban |
| Emergency stop | One switch for every number | For when something looks wrong |

All are adjustable under **Settings → Safety**. See [docs/RISKS.md](docs/RISKS.md) for the honest version of what these do and do not prevent.

## REST API

Authenticate with `Authorization: Bearer ch_...` (create keys under **Integrations**). Keys carry scopes and can be limited to
specific numbers; requests are rate limited per key. The live OpenAPI document is served at `/api/v1/openapi.json`.

| Method | Path | Scope |
|---|---|---|
| `GET` | `/api/v1/accounts` | `accounts:read` |
| `GET` | `/api/v1/groups` | `groups:read` |
| `GET` | `/api/v1/posts`, `/api/v1/posts/:id` | `posts:read` |
| `POST` | `/api/v1/posts` (creates drafts) | `posts:write` |
| `POST` | `/api/v1/posts/:id/schedule` | `posts:schedule` |
| `POST` | `/api/v1/posts/:id/cancel` | `posts:write` |
| `DELETE` | `/api/v1/posts/:id` | `posts:write` |
| `POST` | `/api/v1/media` | `posts:write` |

```bash
curl -X POST http://localhost:3100/api/v1/posts \
  -H "Authorization: Bearer ch_YOUR_KEY" -H "Content-Type: application/json" \
  -d '{"account":"NUMBER_ID","group":"GROUP_ID","body":"Hello!","sendAt":"2026-11-02T10:00:00Z"}'
```

## Webhooks

Subscribe to any of: `post.sent`, `post.failed`, `post.missed`, `post.delivered`, `post.read`, `account.connected`,
`account.disconnected`, `account.logged_out`, `account.paused`, `group.synced` (or `*`).

Each delivery is a JSON `POST` with headers `x-hub-event`, `x-hub-delivery` and, when a secret is set, an HMAC
`x-hub-signature`. Failed deliveries retry with backoff and can be retried by hand from the admin panel. Outbound URLs pass an
SSRF guard.

```json
{ "event": "post.sent", "at": "2026-11-02T04:30:02.000Z",
  "data": { "post": "...", "account": "...", "group": "...", "groupName": "Announcements", "messageId": "..." } }
```

## MCP server for AI assistants

Let Claude or any MCP client draft posts for you, safely. The MCP server talks only to the public API with a scoped key.

```json
{
  "mcpServers": {
    "community-hub": {
      "command": "node",
      "args": ["dist/mcp/index.js"],
      "env": { "HUB_URL": "http://localhost:3100", "HUB_API_KEY": "ch_YOUR_KEY" }
    }
  }
}
```

Tools: `list_numbers`, `list_groups`, `list_posts`, `create_draft`, `schedule_post` (only with `posts:schedule`), `cancel_post`,
`delete_post`. Give the assistant a key without `posts:schedule` and it can only ever create drafts for a person to approve.

## Security

- Secrets and WhatsApp sessions encrypted at rest (AES-256-GCM, key derived from `MASTER_KEY`), never returned by the API.
- Role-based access, scoped API keys, per-key rate limits, an activity log of every change.
- SSRF guard on outbound webhook URLs, HMAC-signed webhook deliveries.
- Message text and member numbers are never stored in analytics; only counts.

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the parts fit together
- [docs/OPERATIONS.md](docs/OPERATIONS.md): deploying, backups, upgrades, troubleshooting
- [docs/RISKS.md](docs/RISKS.md): the ban risk, and how the safety engine reduces it
- [docs/RESEARCH.md](docs/RESEARCH.md): the open-source WhatsApp landscape and what this project learned from it

## Known limits

Being upfront saves you time:

- **It uses an unofficial WhatsApp protocol (Baileys), so a number can be restricted or banned.** The safety engine lowers the risk but cannot remove it. Read `docs/RISKS.md` before connecting a number you care about.
- **Use a number you can afford to lose** while you learn how it behaves.
- **Only message people who agreed to hear from you.** Following WhatsApp's terms and local law is your responsibility.

Found a gap? [Open an issue](https://github.com/Adnanali5454/whatsapp-community-hub/issues).

## Roadmap

- [ ] Official Cloud API transport for groups the business number creates
- [ ] A/B variants with automatic winner selection
- [ ] Per-group content calendars and approval chains
- [ ] Multi-language AI drafting presets
- [ ] Prometheus metrics endpoint

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Tests use a fake WhatsApp transport; never
commit real phone numbers, group IDs or session files.

## License and credit

Released under the [MIT License](LICENSE).

**Copyright © 2026 Syed Ali Adnan.** You may use, modify and distribute this project, including commercially, as long as the
copyright notice and license text stay with every copy. If Community Hub helps you, please credit **Syed Ali Adnan** with a link
to [github.com/Adnanali5454](https://github.com/Adnanali5454).

This project is not affiliated with, endorsed by or sponsored by WhatsApp or Meta.
