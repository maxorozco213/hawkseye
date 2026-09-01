# Photo Portfolio Developer Notes

Standalone memory jog for architecture, access, setup, publishing, and
deployment.

## Architecture

```text
browser -> Cloudflare Tunnel -> Nginx -> Astro SSR -> Go API -> Postgres
                                  |             |          -> Garage
                                  +-- /media/* -+

Windows library -> WSL publisher -> SSH tunnel -> Go API
imports         -> Node/Sharp generator -----------^
```

Astro and React render the site. Go owns authentication, catalog APIs, and
media. Postgres stores catalog state; Garage stores originals and thumbnails.
Production uses the WSL publisher and keeps its watch generator stopped.

## Setup

Local development needs Docker Compose. WSL publishing needs Node.js 22,
pnpm 9, OpenSSH, and a Tailscale route to production.

```bash
cd /path/to/photo-portfolio
mkdir -p imports config
pnpm --dir generator install --frozen-lockfile
./scripts/docker-up.sh --build -d
```

Create an ignored root `.env`.

| Core variable          | Value/default       | Purpose                    |
| ---------------------- | ------------------- | -------------------------- |
| `POSTGRES_USER`        | `photo_portfolio`   | Database user              |
| `POSTGRES_PASSWORD`    | Required            | Database password          |
| `POSTGRES_DB`          | `photo_portfolio`   | Database name              |
| `SITE_PASSWORD`        | Required            | Owner/publisher credential |
| `ACCESS_COOKIE_SECRET` | Required, 32+ chars | Stable cookie signing      |
| `GARAGE_ACCESS_KEY`    | Required            | Garage access key          |
| `GARAGE_SECRET_KEY`    | Required            | Garage secret key          |
| `GARAGE_RPC_SECRET`    | Required, 64 hex    | Garage RPC                 |
| `GARAGE_ADMIN_TOKEN`   | Required            | Garage administration      |
| `GARAGE_METRICS_TOKEN` | Required            | Garage metrics             |

| Production variable                 | Purpose/default                  |
| ----------------------------------- | -------------------------------- |
| `CLOUDFLARE_TUNNEL_TOKEN`           | Public tunnel                    |
| `SYSTEM_HEALTH_HUB_CONNECTION_URL`  | Alloy destination                |
| `SYSTEM_HEALTH_HUB_API_KEY`         | Alloy bearer token               |
| `PHOTO_PORTFOLIO_BACKEND_IMAGE`     | Backend image digest             |
| `PHOTO_PORTFOLIO_GENERATOR_IMAGE`   | Generator image digest           |
| `PHOTO_PORTFOLIO_FRONTEND_IMAGE`    | Frontend image digest            |
| `PHOTO_IMPORT_DIRECTORY`            | Import path; `./imports`         |
| `PHOTO_PORTFOLIO_BACKEND_BIND_PORT` | Private publisher port; `44000`  |
| `HOST_GID`                          | Album access file group; `1000`  |
| `GENERATOR_LOG_LEVEL`               | Generator logs; `info`           |
| `ALLOY_HOST_LABEL`                  | Log host; `photo-portfolio-prod` |

Keep `.env` and `config/album-access.json` private.

## Access

| Target               | Connection                                           |
| -------------------- | ---------------------------------------------------- |
| Local site           | `http://localhost:8080`                              |
| Local backend health | `http://localhost:4000/healthz`                      |
| Production site      | Cloudflare Tunnel hostname                           |
| Production host      | `ssh deploy@portfolio-host` over Tailscale                |
| Production backend   | Host loopback `44000` through publisher's SSH tunnel |

`portfolio-host` must resolve on the tailnet. Developer publishing uses normal
OpenSSH; GitHub Actions joins the tailnet and uses Tailscale SSH for deployment.
Only the website is public. Use `SITE_PASSWORD` at `/access/login`.

CI needs `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET`, `TS_DEPLOY_HOST`, and
`TS_DEPLOY_PATH`.

## Publish photos

Default root:
`/mnt/c/path/to/photos`. Default scopes:
`California`, `Family`, `Other`, `Travel`, and `Washington`.

```bash
alias publish-photos='/path/to/photo-portfolio/scripts/publish-local-photos.sh'
```

| Command                                     | Result                             |
| ------------------------------------------- | ---------------------------------- |
| `publish-photos` or `--check`               | Offline cached comparison          |
| `publish-photos --sync-manifest`            | Refresh production manifest        |
| `publish-photos --publish`                  | Validate, upload, publish, refresh |
| `publish-photos --add Oregon "New York"`    | Add top-level scopes               |
| `publish-photos --exclude "Travel/Private"` | Exclude and unpublish a subtree    |

```bash
publish-photos --sync-manifest
publish-photos --check
publish-photos --publish
publish-photos --check
```

Production is authoritative; the local manifest is only a cache. Exclusions
remove production objects, not local files. If the post-publish refresh fails,
run `--sync-manifest` instead of publishing again.

Key overrides:

| Variable                          | Default                        |
| --------------------------------- | ------------------------------ |
| `LOCAL_PHOTO_ROOT`                | Windows library path above     |
| `LOCAL_GENERATOR_STATE_DIRECTORY` | `.local/generator-state`       |
| `LOCAL_PHOTO_DIRECTORY_FILE`      | `.local/publisher-directories` |
| `LOCAL_PHOTO_EXCLUDE_FILE`        | `.local/publisher-excludes`    |
| `LOCAL_PUBLISH_SSH_TARGET`        | `deploy@portfolio-host`             |
| `LOCAL_PUBLISH_LOCAL_PORT`        | `44000`                        |

### Featured/home page

Add ordered, import-root-relative photo paths to
`<PHOTO_IMPORT_DIRECTORY>/featured.json`:

```json
["Travel/Japan/temple.jpg", "Family/portrait.jpg"]
```

The watch generator applies this file; array order is home-page order. The WSL
publisher preserves production featured settings and does not apply the file.

## Deploy

Run the GitHub Actions workflow `Build, publish, and deploy containers` from
`master`. It deploys pinned image digests through Tailscale SSH.

Manual production start:

```bash
./scripts/prod-docker-up.sh --pull
docker compose -f docker-compose.prod.yml ps -a
```

Keep `generator` stopped in production. Never expose `/private/v1/*` or port
`44000`. Preserve `auth_db_data`, `garage_data`, and `generator_state`.
