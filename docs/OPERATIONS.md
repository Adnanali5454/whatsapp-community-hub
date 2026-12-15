# Operations

## Deploy

`docker compose up -d --build` starts PostgreSQL, the API (which applies migrations on start) and the worker. Put a reverse proxy with HTTPS in front of port 3100 (the compose file binds it to localhost). Set the public address in Settings, General.

- The image build needs `git` (installed in the build stage) because the WhatsApp library pulls one dependency from GitHub.
- Environment: `DATABASE_URL` and `MASTER_KEY` only (optional `PORT`, `HOST`). Generate the key with `node scripts/gen-key.mjs`.
- **Back up the master key outside the server.** Changing or losing it means saved secrets (AI key, mail password, webhook secrets) and every linked number's login must be entered again.

## First run

1. Open the site: it asks for the owner account.
2. Settings: set the time zone, the public address and, if wanted, email and the AI key (use the test buttons).
3. Numbers and groups: add a number, scan the QR code, switch on groups.
4. Settings, Safety: review the limits. Defaults are cautious (20 posts a day, 6 an hour, 45 to 120 s apart, quiet hours 22:00 to 07:00, a 14 day warm-up).

## Backups

- **Database:** `pg_dump` the `community_hub` database on a schedule and keep copies off the server. It holds everything, including the encrypted logins.
- **Configuration only:** System, "Download configuration backup" (owner) gives a JSON of people, numbers, groups, templates, webhooks and changed settings, without passwords, logins or secrets.
- Restore: restore the database dump and start with the same `MASTER_KEY`.

## Upgrades

`git pull && docker compose up -d --build`. Migrations are forward only and run when the API starts. Start the API before the worker (compose does this).

## Troubleshooting

| Symptom | Look at |
|---|---|
| Red banner "posting service is not running" | `docker compose logs worker`; the worker needs the API to have migrated the database first |
| A number shows "error" and retries | Numbers page shows the last error; WhatsApp disconnects are retried with a growing wait; "logged out" needs a new link |
| Posts stay scheduled | the number is paused, quiet hours, the emergency stop is on, the daily/hourly cap is reached (warm-up lowers it), or the worker is down. System shows overdue posts |
| Posts become Missed | they were later than "Latest a post may go out" (Settings, Safety) when the worker could send; move them to a new time |
| Failed with "error 420" | WhatsApp refused the message. The reason is shown in words (not a member, admins only, no other member in the group, or the number may be restricted) |
| A group has only you in it | WhatsApp refuses posts to it; add someone first |
| Need more detail from the WhatsApp library | Settings, Worker, library log level `debug` (verbose), then back to `silent` |

## Break-glass: nobody can sign in

`docker compose exec api node dist/server/db/reset-password.js owner@company.com` prints a one-time temporary password, unlocks and re-enables that person, and ends their sessions. They choose a new password at the next sign-in. Run it only on the server.

## Security notes

- Sign-in uses scrypt password hashes, sessions in the database (HttpOnly, SameSite=Lax cookies), account lockout and per-address throttling; state-changing requests from a browser must carry a custom header (CSRF).
- Webhook receivers are checked against private network addresses (SSRF) unless an administrator allows them; deliveries are signed (`X-Hub-Signature`).
- API keys are shown once and stored hashed; they have scopes and can be limited to some numbers.
- Everything that changes state is recorded in the activity log (no secrets, no message text).
