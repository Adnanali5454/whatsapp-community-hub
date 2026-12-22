# Set up Community Hub, step by step

Community Hub is one calendar for all your WhatsApp group posts. It is free and open source. This guide is for people who have not done this before.

> [!WARNING]
> This uses an unofficial WhatsApp connection. **WhatsApp can restrict or ban your number.** Use a spare number, never your main one. Read [RISKS.md](RISKS.md) first.

## 1. Install three free tools

| Tool | Why you need it | Check it works |
|---|---|---|
| [Git](https://git-scm.com/downloads) | Downloads the code | `git --version` |
| [Node.js](https://nodejs.org) 22 or newer | Runs the app | `node -v` |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | Runs the database | `docker ps` |

Open Docker Desktop once and leave it running. Then open a terminal: **Terminal** on Mac or Linux, **Git Bash** on Windows (it comes with Git).

## 2. Download Community Hub

```bash
git clone https://github.com/Adnanali5454/whatsapp-community-hub.git
cd whatsapp-community-hub
```

## 3. Make your settings file

```bash
cp .env.example .env
node scripts/gen-key.mjs
```

The second command prints a long key. Open `.env` in a text editor and put it after `MASTER_KEY=`. Keep a copy somewhere safe. If you lose it, you have to link your numbers again.

## 4. Start it

```bash
docker compose up -d --build
```

The first time takes a few minutes.

## 5. Open it

Go to http://localhost:3100 and create the owner account.

## 6. Your first five minutes

1. Open **Numbers and groups**, then **Add a number**.
2. On the spare phone open WhatsApp, then **Settings**, then **Linked devices**, and scan the code.
3. Switch on one small test group that you own.
4. Open the **Calendar**, write a post and schedule it a few minutes from now.
5. Open **System** and find the emergency stop, so you know where it is.

## 7. Stay safe

- Only post to groups that want your posts.
- A new number starts at 3 posts a day and grows slowly. Leave that on.
- If WhatsApp shows a warning on the phone, press the emergency stop.

## If something goes wrong

| What you see | What to do |
|---|---|
| `Cannot connect to the Docker daemon` | Open Docker Desktop, wait until it is running, then try again. |
| `port is already allocated` (3100) | Another app is using that port. Add `PORT=3200` to `.env`, start again, and open http://localhost:3200. |
| A banner says the posting service is not running | Run `docker compose up -d` again and check `docker compose logs worker`. |

## Good to know

- Your number can be banned. No setting removes that risk.
- It never messages single people, only groups you switch on.

The install was run on a clean copy on 22 December 2026, up to the first page. Linking a phone was not part of that test.

## Stuck?

- Open an [issue](https://github.com/Adnanali5454/whatsapp-community-hub/issues) and say which step you were on.
- Want it set up for you? Visit [landingease.com](https://landingease.com).
