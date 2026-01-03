# syntax=docker/dockerfile:1

FROM node:20-alpine AS build

RUN corepack enable \
    && corepack prepare "pnpm@9.12.0" --activate

WORKDIR /app

# Disable Astro telemetry during build.
ENV ASTRO_TELEMETRY_DISABLED=1

# Install dependencies with pnpm (uses lockfile)
COPY frontend/pnpm-lock.yaml ./pnpm-lock.yaml
COPY frontend/package.json ./package.json
RUN pnpm install --frozen-lockfile

# Copy source and build
COPY frontend/. .
RUN pnpm run build

# Serve with Nginx
FROM nginx:alpine AS runner
WORKDIR /usr/share/nginx/html

# Copy build output
COPY --from=build /app/dist ./

# Nginx config with reverse proxy placeholder for auth service (/api)
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

# Default command
CMD ["nginx", "-g", "daemon off;"]
