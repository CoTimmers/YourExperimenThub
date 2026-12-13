# YourExperimenThub frontend — multi-stage build.
#
# Stage 1 (build):   node:22-alpine, npm ci + vite build -> static assets in dist/.
# Stage 2 (runtime): nginx (mainline, alpine), unprivileged, serving the SPA
#                    and reverse-proxying /api + /media to the API (config:
#                    infra/nginx-main.conf + infra/nginx.conf).
#
# Base images are pinned by digest (tag kept for readability); Dependabot
# proposes updates (CONTRIBUTING.md "Dependencies and pins").
#
# The nginx config (infra/nginx.conf, shared ops-owned config) and the
# researcher documentation (docs/*.md, which the app renders at /guide) live
# OUTSIDE this build context, so they are pulled in via named additional
# build contexts:
#   - docker compose: wired up in docker-compose.yml (additional_contexts).
#   - plain docker:   docker build --build-context infra=./infra --build-context docs=./docs -f frontend/Dockerfile ./frontend

# --- Stage 1: build ----------------------------------------------------------
FROM node:22.24.0-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts index.html ./
COPY src ./src
# docs/ beside the project, as in the repository (src/pages/GuidePage.tsx
# imports ../../../docs/*.md?raw).
COPY --from=docs *.md /docs/
RUN npm run build

# --- Stage 2: runtime --------------------------------------------------------
# Unprivileged: the image's `nginx` user (uid 101), port 8080, and nothing
# written outside /tmp/nginx — docker-compose.yml runs it with a read-only
# root filesystem, a tmpfs on /tmp and no capability.
FROM nginx:1.31.11-alpine@sha256:05bbdd396baa23e1a0d84ea5d8794b5fc2ff3f1039570159041fd859d7fec96e

# Alpine's security fixes (pcre2, OpenSSL, libexpat…) between two upstream
# rebuilds of the pinned image: resolved at build time like the API image's
# packages (CONTRIBUTING.md "Not pinned"). nginx itself comes from nginx.org's
# repository, which the image does not keep, so it is not touched.
RUN apk upgrade --no-cache

# Process-level settings (pid, temp paths, workers; infra/nginx-main.conf) and
# the site: SPA + proxy + security headers + limit_req + access-log format.
COPY --from=infra nginx-main.conf /etc/nginx/nginx.conf
COPY --from=infra nginx.conf /etc/nginx/conf.d/default.conf

# Start-time settings, rendered by the stock entrypoint into /tmp/nginx/conf.d:
#   - 15-yeh-edge.envsh creates that directory, validates
#     NGINX_TRUSTED_PROXIES (trusted upstream, realip) and NGINX_HSTS, and
#     chooses the CSP additions of the optional Google services from
#     RECAPTCHA_SITE_KEY / GA_MEASUREMENT_ID (sourced; must be executable to
#     be picked up);
#   - 20-envsubst-on-templates.sh (stock) renders templates/*.template.
#     NGINX_ENVSUBST_FILTER restricts substitution to NGINX_* variables so
#     nginx's own $vars are never touched.
COPY --from=infra templates/ /etc/nginx/templates/
COPY --from=infra docker-entrypoint.d/ /docker-entrypoint.d/
RUN chmod +x /docker-entrypoint.d/*.envsh
ENV NGINX_ENVSUBST_FILTER=^NGINX_ \
    NGINX_ENVSUBST_OUTPUT_DIR=/tmp/nginx/conf.d

COPY --from=build /app/dist /usr/share/nginx/html

USER nginx
EXPOSE 8080

# nginx's stock entrypoint already uses exec form and handles SIGQUIT/SIGTERM.
CMD ["nginx", "-g", "daemon off;"]
