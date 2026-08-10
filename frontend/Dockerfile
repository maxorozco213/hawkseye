# syntax=docker/dockerfile:1

# The frontend target comes first so its content-only build context never has
# to evaluate importer COPY instructions. The importer target below is built
# separately and supplies the application source and dependencies.
ARG IMPORTER_IMAGE=photo-portfolio-prod-importer:local
FROM ${IMPORTER_IMAGE} AS build

# Compose uses frontend/src/content as this build's entire context.
COPY . ./src/content
RUN SKIP_SCAN=true pnpm run build

FROM nginx:alpine AS frontend
WORKDIR /usr/share/nginx/html

COPY --from=build /app/dist ./
COPY --from=build /app/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]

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

FROM node:22-alpine AS importer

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

CMD ["pnpm", "run", "scan"]
