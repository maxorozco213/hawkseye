# syntax=docker/dockerfile:1

FROM node:26-alpine AS dependencies

RUN npm install --global "pnpm@12.23.0"

WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm install --frozen-lockfile

FROM node:26-alpine AS application

RUN npm install --global "pnpm@12.23.0"

WORKDIR /app

ENV ASTRO_TELEMETRY_DISABLED=1

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .

RUN pnpm run build

FROM application AS frontend

ENV HOST=0.0.0.0 \
    PORT=4321

EXPOSE 4321

CMD ["node", "dist/server/entry.mjs"]
