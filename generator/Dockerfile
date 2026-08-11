# syntax=docker/dockerfile:1

FROM node:22-alpine AS dependencies

RUN apk add --no-cache build-base pkgconf python3 vips-dev \
    && corepack enable \
    && corepack prepare "pnpm@9.12.0" --activate

WORKDIR /app
ENV SHARP_FORCE_GLOBAL_LIBVIPS=1

COPY package.json tsconfig.json ./
RUN pnpm install --no-frozen-lockfile

FROM node:22-alpine AS application
RUN apk add --no-cache vips vips-cpp vips-heif \
    && corepack enable \
    && corepack prepare "pnpm@9.12.0" --activate

WORKDIR /app
ENV SHARP_FORCE_GLOBAL_LIBVIPS=1 NODE_ENV=production

COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src

RUN pnpm run typecheck

CMD ["pnpm", "run", "start"]
