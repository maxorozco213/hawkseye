# syntax=docker/dockerfile:1

FROM node:22-alpine AS build

RUN corepack enable \
    && corepack prepare "pnpm@9.12.0" --activate

WORKDIR /app

# Disable Astro telemetry during build.
ENV ASTRO_TELEMETRY_DISABLED=1

# Install dependencies with pnpm (uses lockfile)
COPY frontend/pnpm-lock.yaml ./pnpm-lock.yaml
COPY frontend/package.json ./package.json
RUN pnpm install --frozen-lockfile

# Copy source and build the image's standalone fallback release. The running
# photo-sync service publishes the current library into the shared site volume.
COPY frontend/. .
RUN SKIP_SCAN=true pnpm run build

# Serve with Nginx
FROM nginx:alpine AS runner
WORKDIR /srv/site

# Keep a standalone fallback release in the image. Production photo-sync
# publishes newer releases through the volume mounted at /srv/site.
COPY --from=build /app/dist ./releases/bootstrap/
RUN ln -s releases/bootstrap current

# Nginx config for static routes; legacy API paths stay unavailable.
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

# Default command
CMD ["nginx", "-g", "daemon off;"]
