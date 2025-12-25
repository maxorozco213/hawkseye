# syntax=docker/dockerfile:1

FROM node:20-alpine AS build
ENV HOME="/tmp"
ENV COREPACK_HOME="/usr/local/share/corepack"
ENV PNPM_HOME="/usr/local/share/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN mkdir -p "$COREPACK_HOME" \
    && corepack enable \
    && corepack prepare "pnpm@9.12.0" --activate \
    && chmod -R a+rX "$COREPACK_HOME"

WORKDIR /app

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
