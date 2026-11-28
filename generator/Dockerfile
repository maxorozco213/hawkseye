# syntax=docker/dockerfile:1

FROM node:26-alpine AS dependencies

RUN npm install --global "pnpm@9.12.0"

WORKDIR /app

COPY package.json pnpm-lock.yaml tsconfig.json ./
RUN pnpm install --frozen-lockfile

FROM node:26-alpine AS application
RUN npm install --global "pnpm@9.12.0"

WORKDIR /app
ENV NODE_ENV=production \
    VIPS_NOVECTOR=1

COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json pnpm-lock.yaml tsconfig.json ./
COPY src ./src

RUN pnpm run typecheck

CMD ["pnpm", "run", "start"]
