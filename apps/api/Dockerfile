# syntax=docker/dockerfile:1

FROM node:24.11.1-alpine3.21 AS base
RUN npm install -g pnpm@12.18.0

# Install all workspace dependencies
FROM base AS deps
WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN pnpm install --frozen-lockfile

# Build shared package, generate Prisma Client, compile TypeScript, and prune prod deps
FROM deps AS builder
WORKDIR /app

COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN pnpm --filter @app/shared build
RUN DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" \
    pnpm --filter @app/api exec prisma generate
RUN pnpm --filter @app/api build

RUN pnpm --filter @app/api --prod deploy --legacy /prod/api \
    && mkdir -p /prod/api/node_modules/@app/shared \
    && rm -rf /prod/api/node_modules/@app/shared/dist \
    && cp -R /app/packages/shared/dist /prod/api/node_modules/@app/shared/dist \
    && cp -R /app/apps/api/dist /prod/api/dist \
    && cp -R /app/apps/api/prisma /prod/api/prisma \
    && cp /app/apps/api/prisma.config.ts /prod/api/prisma.config.ts \
    && mkdir -p /prod/api/node_modules/.prisma \
    && cp -R /app/node_modules/.pnpm/@prisma+client*/node_modules/.prisma/. /prod/api/node_modules/.prisma/ \
    && for dir in /prod/api/node_modules/.pnpm/@prisma+client*/node_modules; do \
         mkdir -p "$dir/.prisma"; \
         cp -R /app/node_modules/.pnpm/@prisma+client*/node_modules/.prisma/. "$dir/.prisma/"; \
       done \
    && cd /prod/api \
    && node -e "require('@prisma/client'); require('@app/shared'); require('bcrypt')"

# Optional one-off tools/migrations stage (used only via `docker compose ... run --rm migrator`)
FROM builder AS migrator
WORKDIR /app/apps/api
RUN addgroup -g 1001 -S appgroup \
    && adduser -u 1001 -S appuser -G appgroup \
    && mkdir -p /app/apps/api/storage/payment-proofs \
    && chown -R appuser:appgroup /app
USER appuser

# Lean non-root production runtime for both API server and BullMQ worker
FROM node:24.11.1-alpine3.21 AS runner
ENV NODE_ENV=production
WORKDIR /app/apps/api

RUN addgroup -g 1001 -S appgroup \
    && adduser -u 1001 -S appuser -G appgroup \
    && mkdir -p /app/apps/api/storage/payment-proofs \
    && chown -R appuser:appgroup /app

COPY --from=builder --chown=appuser:appgroup /prod/api /app/apps/api

USER appuser
EXPOSE 4000

CMD ["node", "dist/index.js"]
