# syntax=docker/dockerfile:1

FROM node:18-alpine AS build
WORKDIR /app

# Skip image scan during container builds unless overridden
ENV SKIP_SCAN=true

# Install dependencies
COPY frontend/package*.json ./
RUN npm ci

# Copy source and build
COPY frontend/. .
RUN npm run build

# Serve with Nginx
FROM nginx:1.27-alpine AS runner
WORKDIR /usr/share/nginx/html

# Copy build output
COPY --from=build /app/dist ./

# Nginx config with reverse proxy placeholder for backend (/api)
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

# Default command
CMD ["nginx", "-g", "daemon off;"]

