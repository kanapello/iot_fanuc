# Build context: repository root (see deploy/docker-compose.yml).
FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/pnpm-lock.yaml ./
# Optional secret "extra_ca": CA bundle for networks with a TLS-inspecting proxy.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm install -g pnpm@10 && pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

# The stable branch of nginx (1.27 is no longer updated); fixes Alpine has published since the base image was built
FROM nginx:1.30-alpine
RUN apk upgrade --no-cache
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
