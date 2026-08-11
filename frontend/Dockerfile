# syntax=docker/dockerfile:1

FROM node:22-alpine AS dependencies

RUN apk add --no-cache \
      build-base \
      pkgconf \
      python3 \
      vips-dev \
    && npm install --global "pnpm@9.12.0"

WORKDIR /app

ENV SHARP_FORCE_GLOBAL_LIBVIPS=1

COPY pnpm-lock.yaml package.json ./
RUN pnpm install --frozen-lockfile

FROM node:22-alpine AS application

# Sharp's prebuilt linux-x64 binary requires SSE4.2. CoreOS can run in a VM
# that exposes only the x86-64/SSE2 baseline, so use Alpine's baseline-built
# libvips and the Sharp addon compiled against it above.
RUN apk add --no-cache vips vips-cpp vips-heif \
    && npm install --global "pnpm@9.12.0"

WORKDIR /app

ENV ASTRO_TELEMETRY_DISABLED=1 \
    SHARP_FORCE_GLOBAL_LIBVIPS=1

COPY pnpm-lock.yaml package.json ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .

# Fail if Sharp falls back to its SSE4.2 prebuild or AVIF support is missing.
RUN node -e "const sharp=require('sharp'); const libraries=process.report.getReport().sharedObjects; if (!libraries.some((path)=>path.includes('/sharp/src/build/Release/'))) throw new Error('Sharp did not load the source-built addon'); if (!sharp.format.heif.input.file) throw new Error('Sharp AVIF input support is unavailable')"

FROM application AS importer

CMD ["pnpm", "run", "scan"]

FROM application AS sync

CMD ["pnpm", "run", "sync"]

FROM application AS build

RUN SKIP_SCAN=true pnpm run build

FROM nginx:alpine AS frontend
WORKDIR /srv/site

COPY --from=build /app/dist ./releases/bootstrap/
RUN ln -s releases/bootstrap current
COPY --from=build /app/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
