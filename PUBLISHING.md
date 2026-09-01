# Photo Portfolio Operator Guide

Use this guide when you need to remember how the project works or publish new
photos from WSL.

## Quick recovery

Run these commands when the check reports `new unknown` and the SSH tunnel is
unavailable:

```bash
cd /path/to/photo-portfolio
ssh deploy@portfolio-host true
./scripts/publish-local-photos.sh --sync-manifest
./scripts/publish-local-photos.sh --check
```

The publisher uses the same OpenSSH configuration as the terminal command. It
does not reuse an already-open interactive SSH process; it opens and closes its
own forwarding connection.

The `new unknown` result means the local production manifest is missing or
invalid. The sync command downloads a new manifest from the production catalog.

## Project overview

This project is a private, server-rendered photo portfolio.

```text
Windows photo library
        |
        | local WSL publisher
        | Host SSH connection and tunnel
        v
Go backend API ----------> Postgres catalog
        |
        +-----------------> Garage originals and thumbnails

Browser -> Cloudflare -> Nginx -> Astro SSR -> Go backend API
```

The main components have these responsibilities:

| Component                | Responsibility                                                     |
| ------------------------ | ------------------------------------------------------------------ |
| Astro and React          | Render the site and provide gallery interactions.                  |
| Go backend               | Authenticate requests and serve catalog and media APIs.            |
| Postgres                 | Store the active catalog, generation state, and publication lease. |
| Garage                   | Store original images and generated WebP thumbnails.               |
| Node and Sharp generator | Scan photos, create thumbnails, and publish catalog generations.   |
| Local WSL publisher      | Run one explicit generation from the Windows photo library.        |

Production serves only a fully published generation. A failed generation does
not replace the active catalog.

The production catalog is authoritative for local comparisons. The local
manifest is only an offline cache of production source paths.

## Important locations

| Purpose                    | Default location                                      |
| -------------------------- | ----------------------------------------------------- |
| Repository                 | `/path/to/photo-portfolio`   |
| Windows photo root         | `/mnt/c/path/to/photos` |
| Publisher script           | `scripts/publish-local-photos.sh`                     |
| Local production manifest  | `.local/generator-state/production-manifest.json`     |
| Added folder configuration | `.local/publisher-directories`                        |
| Secrets and local settings | `.env`                                                |

The five default photo folders are `California`, `Family`, `Other`, `Travel`,
and `Washington`.

The scanner includes every nested directory inside each configured folder. It
does not scan unconfigured sibling folders.

Supported image extensions are JPG, JPEG, PNG, WebP, AVIF, and GIF.

## One-time local setup

### 1. Install generator dependencies

```bash
cd /path/to/photo-portfolio/generator
pnpm install --frozen-lockfile
```

The script requires Node.js, `pnpm`, SSH, and standard Linux tools. The default
target is `deploy@portfolio-host`; make sure that target works from the same WSL
shell, including any key or agent requirements.

### 2. Configure the site password

Set `SITE_PASSWORD` in the repository root `.env` file. The script also accepts
an exported `SITE_PASSWORD` value.

Do not commit `.env`. Do not paste its contents into logs or issues.

### 3. Optionally create the short command

The repository script is the canonical command:

```bash
./scripts/publish-local-photos.sh --check
```

For the shorter command, add this alias to your shell configuration:

```bash
alias publish-photos='/path/to/photo-portfolio/scripts/publish-local-photos.sh'
```

After you add the alias to `~/.bashrc`, reload the shell:

```bash
source ~/.bashrc
```

The examples below use `publish-photos`. Use the full script path if the alias
is unavailable.

### 4. Verify the production SSH connection

```bash
ssh deploy@portfolio-host true
```

The publisher invokes OpenSSH with `deploy@portfolio-host` and lets your normal
`~/.ssh/config`, key, agent, DNS, and routing settings select the connection.
An SSH session opened in Windows or another WSL instance is not automatically
available to this script.

### 5. Create the first local manifest

```bash
publish-photos --sync-manifest
publish-photos --check
```

The first command reads production. It does not scan or publish local photos.
The second command stays offline and uses the downloaded manifest.

## Normal publishing workflow

### Check the local library

```bash
publish-photos --check
```

Running `publish-photos` without an argument performs the same offline check.

The check performs these actions:

1. It scans every nested folder under each configured top-level folder.
2. It loads the cached production manifest.
3. It compares source-relative paths.
4. It prints local and new-photo counts for each top-level folder.
5. It prints the total count and manifest synchronization time.

The check makes no network connection. It does not upload or change anything.

A photo is `new` when its source-relative path is absent from the cached
production manifest. A changed existing photo can still show as zero new. The
publisher detects changed contents separately during publication.

### Add another top-level folder

```bash
publish-photos --add Oregon "New York"
```

The command verifies each folder and updates `.local/publisher-directories`.
It does not contact production or publish photos.

### Publish the configured folders

```bash
publish-photos --publish
```

The publish command performs these actions:

1. It verifies the configured folders and prints recursive photo counts.
2. It opens an SSH tunnel to the private production backend.
3. It acquires the global production publication lease.
4. It checks production for missing local photos, then publishes changes.
5. It refreshes the local production manifest after success.

Run `publish-photos --check` and review its counts before you start publication.
The publish command also refuses publication when a production photo is missing
from its local scope.

This publisher supports insertions and non-removing updates. Do not use it for
intentional removals or renames.

### Refresh the manifest without publishing

```bash
publish-photos --sync-manifest
```

Use this command after you correct a connection or wrap-up failure. It reads the
complete production catalog and atomically replaces the local manifest.

The command does not need the Windows photo root. It does not upload, delete,
or publish photos.

## Publication safety

The backend grants only one global publication lease. A second publisher gets
an immediate conflict before it can upload.

The active publisher renews its lease every 30 seconds. The lease expires after
five minutes without a successful renewal.

Every catalog mutation and media write requires the lease token. The publisher
attempts a bounded release after success or failure.

Lease expiry permits recovery after a failed release or publisher crash.
Database fencing prevents takeover while an earlier backend write is still
running.

You do not call the lease APIs yourself. The publisher calls them through its
managed SSH tunnel.

The offline check does not need a lease. Manifest synchronization is read-only
and does not need a lease.

The production generator must remain stopped while the WSL publisher owns these
catalog scopes. Otherwise, the production import tree can overwrite the local
publication during a later reconciliation.

The deployed backend must include the publication lease migration and API.
Otherwise, the updated publisher fails safely before its first upload.

## Troubleshooting

### SSH connection times out

Test the exact target from the same WSL shell:

```bash
ssh -vv -o ConnectTimeout=10 deploy@portfolio-host true
```

If this fails, fix the host route, SSH service, key, or agent first. If it works
interactively but the publisher fails, compare the target and SSH configuration;
the publisher starts a separate non-interactive forwarding session and cannot
use credentials or a connection that exist only in another terminal.

### Local port `44000` is already in use

Inspect the listener:

```bash
ss -ltnp 'sport = :44000'
```

Use another local port when the existing listener is intentional:

```bash
LOCAL_PUBLISH_LOCAL_PORT=45123 publish-photos --sync-manifest
LOCAL_PUBLISH_LOCAL_PORT=45123 publish-photos --publish
```

This override changes only the local tunnel endpoint. Production remains on
remote port `44000` unless you also override `LOCAL_PUBLISH_REMOTE_PORT`.

### The check reports `new unknown`

The local manifest is missing or invalid. Restore it with:

```bash
publish-photos --sync-manifest
publish-photos --check
```

The check cannot calculate a new-photo count without a production baseline.
It stays offline by design and does not fetch one automatically.

### Publication succeeds but manifest refresh fails

Production can succeed before the local wrap-up step fails. Do not immediately
publish again. Correct the reported connection or authentication problem first.

Then run:

```bash
publish-photos --sync-manifest
publish-photos --check
```

### Publication reports another publisher

Another publisher holds the global lease. The command fails immediately and
does not wait.

Let the active publisher finish. An abandoned lease expires after five minutes.
Do not bypass the lease.

### Publication lease API returns `404`

Deploy the updated backend and database migration before using the updated
local publisher. The backend creates the lease table during migration startup.

### The script reports a missing folder

Confirm that the Windows drive is mounted in WSL. Then confirm the configured
photo root and folder names.

Use `LOCAL_PHOTO_ROOT` if the library moved.

## Configuration overrides

| Variable                          | Purpose                                      | Default                                               |
| --------------------------------- | -------------------------------------------- | ----------------------------------------------------- |
| `LOCAL_PHOTO_ROOT`                | Windows photo library root                   | `/mnt/c/path/to/photos` |
| `LOCAL_GENERATOR_STATE_DIRECTORY` | Local state and manifest directory           | `.local/generator-state`                              |
| `LOCAL_PHOTO_DIRECTORY_FILE`      | Added top-level folder list                  | `.local/publisher-directories`                        |
| `LOCAL_PUBLISH_SSH_TARGET`        | SSH tunnel destination                       | `deploy@portfolio-host`                                    |
| `LOCAL_PUBLISH_LOCAL_PORT`        | Local tunnel port                            | `44000`                                               |
| `LOCAL_PUBLISH_REMOTE_PORT`       | Production backend port                      | `44000`                                               |
| `GENERATOR_BACKEND_URL`           | Private direct backend URL that bypasses SSH | unset                                                 |
| `GENERATOR_LOG_LEVEL`             | Generator logging detail                     | `debug` for local publication                         |
| `SITE_PASSWORD`                   | Backend operator password                    | `.env` or environment                                 |

Do not expose `/private/v1/*` through public ingress. The production backend
binds its publisher endpoint to host loopback.

## Development and production reminder

Start the complete local development stack with:

```bash
cd /path/to/photo-portfolio
./scripts/docker-up.sh --build -d
```

Open `http://localhost:8080`. Follow backend and generator logs with:

```bash
docker compose logs -f backend generator
```

Production runs Nginx, Astro, Go, Postgres, Garage, Alloy, and Cloudflare
Tunnel. The production Compose project is named `photo-portfolio-prod`.

The deployment wrapper uses immutable backend, generator, and frontend image
references:

```bash
./scripts/prod-docker-up.sh --pull
```

See `README.md` for required image variables, secret variables, import format,
sidecar metadata, observability, and the full production deployment process.

## Short checklist

Before publication:

1. Confirm `ssh deploy@portfolio-host true` works from this WSL shell.
2. Run `publish-photos --check`.
3. Confirm that the new-photo counts match your expectation.
4. Confirm that the production generator remains stopped.
5. Run `publish-photos --publish`.

After publication, confirm that the automatic manifest refresh succeeds. Then
run `publish-photos --check`; the expected new-photo count is zero.
