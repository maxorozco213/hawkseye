# Photo Portfolio

A minimal, responsive photo portfolio built with Astro and React.

## Features

- **Pinterest-style masonry gallery** with responsive columns
- **Lightbox viewer** with keyboard navigation and touch gestures
- **External image directory** - images stored outside the repository
- **Automatic album scanning** from external directory
- **Dark minimal aesthetic**
- **Fully responsive** - mobile, tablet, and desktop

## Setup

## Quick Start (Docker, recommended)

### Development (Ubuntu/Debian/etc.)

```bash
docker compose up --build
```

Visit `http://localhost:8080` (Astro dev server inside the container).

### Development (Fedora / SELinux)

```bash
UID=$(id -u) GID=$(id -g) docker compose -f docker-compose.yml -f docker-compose.fedora.yml up --build
```

The Fedora override:
- applies `:Z` labels for SELinux
- uses container entrypoints to fix volume ownership before dropping to your UID/GID

### Production (Nginx)

```bash
docker compose -f docker-compose.prod.yml up --build
```

Visit `http://localhost:8080` (Nginx serves the built site).

## Local Dev (no Docker)

### 1. Install Dependencies

```bash
cd frontend
npm install
```

### 2. Configure Image Directory

Create a `.env` file in `frontend/`:

```bash
IMAGE_DIRECTORY=/path/to/your/images
```

**Directory Structure:**

Your external image directory should be organized like this:

```
/path/to/your/images/
├── featured/          # Images for the home page
│   ├── image1.jpg
│   ├── image2.jpg
│   └── ...
├── album-name-1/     # Album folders
│   ├── photo1.jpg
│   ├── photo2.jpg
│   └── ...
└── album-name-2/
    ├── photo1.jpg
    └── ...
```

### 3. Scan Images

Scan your external image directory to generate albums:

```bash
npm run scan
```

This will:
- Create album metadata files in `src/content/albums/`
- Create symlinks to your external images
- Preserve existing album metadata (title, description, date, etc.)

### 4. Development

```bash
npm run dev
```

The site will be available at `http://localhost:3000`

### 5. Build

```bash
npm run build
```

The build process automatically runs the scan script before building.

## Scripts (run from `frontend/`)

- `npm run dev` - Start development server
- `npm run build` - Build for production (includes image scan)
- `npm run preview` - Preview production build
- `npm run scan` - Scan external image directory
- `npm run scan:watch` - Watch mode for scanning (useful during development)

## Auth Service & Infra

- A Go-based auth service lives in `backend/` following a ports/adapters layout (`cmd/`, `internal/core`, `internal/adapters`).
- `docker-compose.yml` now starts the auth API on `:4000`, Postgres (`db`), and Garage object storage (`garage`) alongside the frontend.
- Fedora (SELinux): use `docker compose -f docker-compose.yml -f docker-compose.fedora.yml up --build` to apply `:Z` relabels and host UID/GID handling.
- Garage pulls from the official GHCR image `ghcr.io/garagehq/garage` (Docker Hub mirror: `dxflrs/garage`); using the unqualified `garagehq/garage` name on Docker Hub fails.
- Garage uses the bundled single-node config at `infra/garage/garage.toml` with the secret at `/etc/garage_rpc_secret` (bind-mounted from `infra/garage/secret_file.txt`); for local dev, `GARAGE_ALLOW_WORLD_READABLE_SECRETS=true` is set in Compose.
- Defaults are wired for local development; override env vars (`AUTH_DATABASE_URL`, `GARAGE_S3_ENDPOINT`, etc.) as needed.
- Compose environment values live in `.env` (git-ignored); adjust values there (e.g., `NODE_ENV`, log levels, DB/garage creds) before running dev or prod compose files.
- The backend dev container uses `GOPROXY=direct` and `GOSUMDB=off` to avoid blocked `proxy.golang.org`/`sum.golang.org`; override if you rely on the proxy.

### Environment Variables

- `IMAGE_DIRECTORY` - Path to external image directory (required for scanning)
- `SKIP_SCAN` - Set to `true` to skip image scanning (useful in CI/CD)

### Ports

- Frontend dev server: `8080`
- Backend API: `4000`
- Postgres: `5432`
- Garage: `3900` (S3), `3901` (RPC), `3902` (Admin API)

## How It Works

1. **External Images**: Images are stored in a directory outside the repository (configured via `IMAGE_DIRECTORY` env var)
2. **Symlinks**: The scan script creates symlinks from `src/content/albums/[name]/images/` to your external images
3. **Metadata**: Album metadata is stored in `src/content/albums/[name]/index.md`
4. **No Git Commits**: Since images are symlinked, you don't need to commit them to git

## Customizing Albums

After running the scan, you can edit the album metadata files in `src/content/albums/[name]/index.md`:

```markdown
---
title: "My Album Title"
description: "Album description"
date: 2024-12-01
cover: ./images/cover.jpg
featured: false
---

Optional markdown content about the album.
```

The scan script will preserve your customizations when you run it again.

## Adding New Images

1. Add images to your external directory (either in album folders or `featured/`)
2. Run `npm run scan` to update the portfolio
3. The changes will be reflected immediately

**Note:** The scan script will:
- Create new albums for new folders
- Update existing albums with new images
- Remove symlinks for deleted images
- Preserve your custom album metadata (title, description, etc.)

## Tech Stack

- **Astro** - Static site generator
- **React** - UI components (Gallery, Lightbox)
- **TypeScript** - Type safety
- **CSS** - Custom responsive styles with CSS variables
