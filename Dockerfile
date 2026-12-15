# Community Hub: one image runs the API (default), the worker (command `worker`) and the migration command.
#   docker build -t community-hub .
#   docker run -p 3100:3100 -e DATABASE_URL=... -e MASTER_KEY=... community-hub            # API and web app
#   docker run -e DATABASE_URL=... -e MASTER_KEY=... community-hub node dist/worker/index.js   # posting worker (exactly one)

FROM node:22-bookworm-slim AS build
WORKDIR /app
# git is needed only here: the WhatsApp library pulls one dependency from GitHub over https
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* \
 && git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3100
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/drizzle ./drizzle
COPY --from=build --chown=node:node /app/package.json ./package.json
USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3100)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]
