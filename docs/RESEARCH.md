# Research notes (October 2026)

What the open-source WhatsApp tools do, what the official platform allows, and what we took from it. Most of these sources are vendor and community pages, so treat specific numbers as indicative.

## The official platform
- Meta's WhatsApp Business Platform (Cloud API) is built for messaging individuals with approved templates to people who opted in, priced per message.
- A Groups API exists for groups the business number itself creates; vendor guides put the limit at about 8 participants and say people join by invite link. There is **no Communities API and no Channels API**; Channels have no scheduling at all (posts are manual).
- Sources: [Unipile](https://www.unipile.com/whatsapp-group-api/), [Periskope](https://periskope.app/blog/whatsapp-groups-api-requirements-eligibility-limits), [WOZTELL](https://support.woztell.com/portal/en/kb/articles/the-first-guide), [Wati](https://www.wati.io/en/blog/whatsapp-channels/), [Whapi.Cloud](https://whapi.cloud/blog/whatsapp-channel-api-automation).

## Open-source tools
- **WAHA** (devlikeapro): a Docker REST API with a dashboard and Swagger, engines WEBJS, NOWEB (Baileys) and GOWS. Takeaways: one API per session, a dashboard to manage sessions, webhooks.
- **Evolution API**: a REST API over Baileys and the Cloud API with integrations (Chatwoot, Typebot, n8n, queues, S3). Takeaways: multi-instance management, webhooks and message queues, media storage. One comparison blog claims newer versions require a licence activation; verify before adopting.
- **Baileys** (`@whiskeysockets/baileys`): the library under both. We use it directly so we own the surface and can keep it small.
- **baileys-antiban**: rate limiting with random jitter, a 7 day warm-up, group operation guards and session health monitoring. We built the same ideas into the safety engine.
- Sources: [WAHA vs Evolution discussion](https://github.com/devlikeapro/waha/discussions/1181), [Evolution API](https://github.com/evolution-foundation/evolution-api), [WaHttp comparison](https://wahttp.com/blog/baileys-alternative), [WaSphere landscape](https://wasphere.com/blog/open-source-whatsapp-api-landscape-2026/), [baileys-antiban](https://github.com/kobie3717/baileys-antiban), [Baileys ban reports](https://github.com/WhiskeySockets/Baileys/issues/1869).

## What we took from them, and what we added
| Idea | In Community Hub |
|---|---|
| Per-number sessions, QR and pairing code | Numbers page: QR, or a code to type after entering the phone number |
| REST API with keys, OpenAPI | `/api/v1` with scoped, number-limited keys and `/api/v1/openapi.json` |
| Webhooks | Signed deliveries, retries with back-off, delivery log, retry button |
| Queue and scheduling | A scheduler with limits, quiet hours, grace period and missed posts |
| Anti-ban middleware | Warm-up, jitter, typing, limits, duplicate guard, circuit breaker, emergency stop |
| Dashboard | Analytics from sent posts, delivery acknowledgements, reactions, replies, poll votes and group size history |
| (not in those tools) | Calendar and planner, AI plan with human review, templates, roles, every setting editable in the UI with history, activity log, MCP server |
