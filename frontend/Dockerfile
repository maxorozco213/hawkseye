# syntax=docker/dockerfile:1

FROM node:20-alpine AS build
ENV PNPM_HOME="/usr/local/share/pnpm" \
    PATH="$PNPM_HOME:$PATH"
RUN corepack enable

WORKDIR /app

# Install dependencies with pnpm (uses lockfile)
COPY frontend/pnpm-lock.yaml ./pnpm-lock.yaml
COPY frontend/package.json ./package.json
RUN pnpm install --frozen-lockfile

# Copy source and build
COPY frontend/. .
RUN pnpm run build
RUN pnpm run scan:watch

# Serve with Nginx
FROM nginx:1.27-alpine AS runner
WORKDIR /usr/share/nginx/html

# Copy build output
COPY --from=build /app/dist ./

# Nginx config with reverse proxy placeholder for auth service (/api)
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

# Default command
CMD ["nginx", "-g", "daemon off;"]
