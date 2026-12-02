# FlowTicket backend image. ONE image runs every service. It is used two ways:
#
#   * all-in-one (default deployment, repo-root docker-compose.yml): `node scripts/allinone-start.js` waits for
#     PostgreSQL, applies the migrations and runs the gateway + all services in this one container under a small
#     supervisor (scripts/dev-all.js --production).
#   * one container per service (advanced, backend-ex/docker-compose.yml profile `app`): the compose file picks the
#     entry point per service (e.g. `node microservices/auth-service/server.js`).
#
# The default command (below) starts only the API gateway.
#
#   docker build -t flowticket-backend .          # (or: npm run docker:build)
#   docker run --rm -p 3080:3080 --env-file .env flowticket-backend
#
# Build context is backend-ex/ (see .dockerignore): shared/ and scripts/ are imported by the services, so the
# per-service Dockerfiles in microservices/*/ (which only see their own folder) cannot build them.

# Only the package manifests of the services: editing service source code must not re-run the (slow) installs.
FROM node:20-alpine AS manifests
WORKDIR /src
COPY microservices ./microservices
RUN mkdir /out && find microservices \( -name package.json -o -name package-lock.json \) -not -path '*/node_modules/*' \
    | tar cf - -T - | tar xf - -C /out

FROM node:20-alpine AS dependencies
WORKDIR /app
# Root dependencies first (best layer caching), then the per-service manifests.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY scripts/install-services.js scripts/install-services.js
COPY scripts/lib scripts/lib
COPY shared/service-registry.cjs shared/service-registry.cjs
COPY --from=manifests /out/microservices ./microservices
RUN node scripts/install-services.js --force
# Drop packages nobody imports and per-service copies identical to the root ones (hundreds of MB, see the script).
COPY scripts/docker-slim.js scripts/docker-slim.js
RUN node scripts/docker-slim.js

FROM node:20-alpine AS production
RUN apk add --no-cache dumb-init
RUN addgroup -g 1001 -S nodejs && adduser -S nodejs -u 1001 -G nodejs
WORKDIR /app

COPY --from=dependencies --chown=nodejs:nodejs /app/node_modules ./node_modules
# node_modules of the services first, then their source on top (node_modules is excluded by .dockerignore)
COPY --from=dependencies --chown=nodejs:nodejs /app/microservices ./microservices
COPY --chown=nodejs:nodejs microservices ./microservices
COPY --chown=nodejs:nodejs package.json ./
COPY --chown=nodejs:nodejs api-gateway-direct.js ecosystem.config.cjs ./
COPY --chown=nodejs:nodejs shared ./shared
COPY --chown=nodejs:nodejs scripts ./scripts
COPY --chown=nodejs:nodejs database/migrations ./database/migrations
COPY --chown=nodejs:nodejs database/seed ./database/seed

# Writable runtime dirs (logs, uploads) - mount volumes here in production
RUN mkdir -p logs uploads && chown nodejs:nodejs logs uploads
USER nodejs

ENV NODE_ENV=production
EXPOSE 3080

# Gateway health check; docker-compose.yml defines the per-service checks.
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:3080/health || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "api-gateway-direct.js"]
