# YourExperimenThub frontend — multi-stage build.
#
# Stage 1 (build):   node:22-alpine, npm ci + vite build -> static assets in dist/.
# Stage 2 (runtime): nginx:alpine, unprivileged, serving the SPA and
#                    reverse-proxying /api + /media to the API (config:
#                    infra/nginx-main.conf + infra/nginx.conf).
#
# The nginx config lives OUTSIDE this build context (infra/nginx.conf is shared
# ops-owned config), so it is pulled in via a named additional build context:
#   - docker compose: wired up in docker-compose.yml (additional_contexts).
#   - plain docker:   docker build --build-context infra=./infra -f frontend/Dockerfile ./frontend

# --- Stage 1: build ----------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build

# --- Stage 2: runtime --------------------------------------------------------
# Unprivileged: the image's `nginx` user (uid 101), port 8080, and nothing
# written outside /tmp/nginx — docker-compose.yml runs it with a read-only
# root filesystem, a tmpfs on /tmp and no capability.
FROM nginx:alpine

# Process-level settings (pid, temp paths, workers; infra/nginx-main.conf) and
# the site: SPA + proxy + security headers + limit_req + access-log format.
COPY --from=infra nginx-main.conf /etc/nginx/nginx.conf
COPY --from=infra nginx.conf /etc/nginx/conf.d/default.conf

# Start-time settings, rendered by the stock entrypoint into /tmp/nginx/conf.d:
#   - 15-yeh-edge.envsh creates that directory and validates
#     NGINX_TRUSTED_PROXIES (trusted upstream, realip) and NGINX_HSTS
#     (sourced; must be executable to be picked up);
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
