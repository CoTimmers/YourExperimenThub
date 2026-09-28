# YourExperimenThub frontend — multi-stage build.
#
# Stage 1 (build):   node:22-alpine, npm ci + vite build -> static assets in dist/.
# Stage 2 (runtime): nginx:alpine serving the SPA and reverse-proxying
#                    /api + /media to the API (config: infra/nginx.conf).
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
FROM nginx:alpine

# SPA + proxy + security headers + auth limit_req + media log format.
# Replaces the stock default.conf (same include point inside http{}).
COPY --from=infra nginx.conf /etc/nginx/conf.d/default.conf

# Opt-in trusted-upstream (realip) support, rendered by the stock entrypoint:
#   - 15-trusted-proxies.envsh validates NGINX_TRUSTED_PROXIES and exports
#     NGINX_REAL_IP_DIRECTIVES (sourced; must be executable to be picked up);
#   - 20-envsubst-on-templates.sh (stock) renders templates/*.template into
#     /etc/nginx/conf.d/. NGINX_ENVSUBST_FILTER restricts substitution to
#     NGINX_* variables so nginx's own $vars are never touched.
COPY --from=infra templates/ /etc/nginx/templates/
COPY --from=infra docker-entrypoint.d/ /docker-entrypoint.d/
RUN chmod +x /docker-entrypoint.d/*.envsh
ENV NGINX_ENVSUBST_FILTER=^NGINX_

COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

# nginx's stock entrypoint already uses exec form and handles SIGQUIT/SIGTERM.
CMD ["nginx", "-g", "daemon off;"]
