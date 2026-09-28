# YourExperimenThub API — multi-stage build.
#
# Stage 1 (build):  full deps, generate the Prisma client from
#   prisma/schema.prisma (PostgreSQL, the same schema as development and CI),
#   compile TS.
# Stage 2 (runtime): node:22-alpine + ffmpeg, production deps + the Prisma CLI
#   (pinned to the lockfile version — needed at container start for
#   `prisma migrate deploy` of prisma/migrations/), non-root, exec-form
#   entrypoint so SIGTERM reaches node.

# --- Stage 1: build ----------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma ./prisma
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# --- Stage 2: runtime --------------------------------------------------------
FROM node:22-alpine
# CHECKPOINT_DISABLE: the Prisma CLI's update check would try to reach the
# network and write a cache file — pointless on a read-only, egress-less root.
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1
WORKDIR /app

# ffmpeg/ffprobe for thumbnails + duration probing; openssl for Prisma's
# musl engine (alpine ships libssl3, this keeps it explicit and future-proof).
RUN apk add --no-cache ffmpeg openssl

# Production dependencies, plus the Prisma CLI pinned to the exact version the
# lockfile resolved (it is a devDependency, but the entrypoint needs it for
# `prisma migrate deploy` — see docker-entrypoint.sh).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npm install --no-save --no-audit --no-fund \
       "prisma@$(node -p "require('./package-lock.json').packages['node_modules/prisma'].version")" \
    && npm cache clean --force

# Generated Prisma client (musl query engine) from build.
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
# Compiled app, the schema and the committed prisma/migrations/ history the
# entrypoint deploys.
COPY --from=build /app/dist ./dist
COPY prisma ./prisma
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Non-root. /app/uploads is the shared media volume mount point; creating and
# chowning it here means a fresh named volume inherits node-writable ownership.
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /app/uploads \
    && chown -R node:node /app/uploads /app/prisma
USER node

EXPOSE 3001

# Exec form all the way down (the entrypoint ends with `exec node dist/server.js`),
# so node is PID 1's direct child and receives SIGTERM for graceful shutdown.
ENTRYPOINT ["docker-entrypoint.sh"]
