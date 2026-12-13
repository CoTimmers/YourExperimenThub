# YourExperimenThub API — multi-stage build.
#
# Stage 1 (build):  full deps, generate the Prisma client from
#   prisma/schema.prisma (PostgreSQL, the same schema as development and CI),
#   compile TS.
# Stage 2 (runtime): node:22-alpine + ffmpeg, production deps — including the
#   Prisma CLI, a production dependency because the container runs
#   `prisma migrate deploy` of prisma/migrations/ at start — non-root,
#   exec-form entrypoint so SIGTERM reaches node.
#
# Base images are pinned by digest (tag kept for readability); Dependabot
# proposes updates. Dependencies come from package-lock.json only (`npm ci`).
# The Alpine packages below are NOT pinned: they are whatever Alpine's
# repository serves at build time. CONTRIBUTING.md "Dependencies and pins".

# --- Stage 1: build ----------------------------------------------------------
FROM node:22.24.0-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma ./prisma
RUN npm run db:generate

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# --- Stage 2: runtime --------------------------------------------------------
FROM node:22.24.0-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
# CHECKPOINT_DISABLE: the Prisma CLI's update check would try to reach the
# network and write a cache file — pointless on a read-only, egress-less root.
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1
WORKDIR /app

# ffmpeg/ffprobe for thumbnails + duration probing; openssl for Prisma's
# musl engine (alpine ships libssl3, this keeps it explicit and future-proof).
# Resolved at build time, deliberately unpinned: Alpine removes a superseded
# package version from its repository, so a pinned `ffmpeg=<version>` would
# break the build at the next security fix. An image rebuilt later than CI's
# scan may therefore carry newer versions of these packages.
RUN apk add --no-cache ffmpeg openssl

# Production dependencies exactly as locked, the Prisma CLI among them (the
# entrypoint runs `prisma migrate deploy` — see docker-entrypoint.sh). Then
# the package managers the base image ships (npm, corepack, yarn) go: nothing
# installs packages at run time, and their own dependency trees would only add
# attack surface (and image-scan findings).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
       /root/.npm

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

# The git commit the image was built from, named by study exports (`meta`;
# lib/app-version.ts): `APP_COMMIT=$(git rev-parse --short HEAD) docker
# compose build` (docker-compose.yml passes it through). Empty = unknown.
# Last, so a new commit only rebuilds this layer.
ARG APP_COMMIT=""
ENV APP_COMMIT=${APP_COMMIT}

EXPOSE 3001

# Exec form all the way down (the entrypoint ends with `exec node dist/server.js`),
# so node is PID 1's direct child and receives SIGTERM for graceful shutdown.
ENTRYPOINT ["docker-entrypoint.sh"]
