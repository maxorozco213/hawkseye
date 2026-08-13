# SSR migration and operations runbook

## Cutover checklist

1. Back up the Postgres and Garage volumes and the import directory.
2. Deploy the generation-aware backend and run its migrations.
3. Update the remotely managed Cloudflare Tunnel origin to
   `http://frontend:4321`, then confirm Nginx, Astro SSR, `/healthz`, password
   login, `/`, `/albums/`, `/search` redirect, and one original/thumbnail
   media request.
4. Sync the local photo library with `scripts/photo-sync.sh --dry-run`, then
   run the real sync after reviewing excludes and the destination path.
5. Start the Sharp generator and wait for its durable state file to report
   `published: true`, `manifestReady: true`, and no `lastError`.
6. Restart the generator and confirm the logs show an empty scope list and a
   `reconcile-skip` for unchanged input; with `debug` enabled, the metadata
   scan is also reported. Catalog keys and fingerprints must remain unchanged.
7. Verify one added, changed, moved, and deleted source photo.
8. Confirm a failed generation leaves the old page/catalog and media serving.
9. Keep the previous image and catalog available as the rollback target until
   these checks are complete.

The repeatable local integration check is `./scripts/test-ssr-migration.sh`.
It uses an isolated Compose project and removes only its temporary import
directory and named test volumes on exit. It is not a CI workflow step; run it
manually when validating a deployment change.

## Production deployment

Production uses `docker-compose.prod.yml` on Fedora CoreOS. The `frontend`
service is Nginx on port `4321`; it proxies to the Astro SSR `astro` service,
also on port `4321`. Cloudflare Tunnel must target `http://frontend:4321`.
Go, Postgres, Garage, and the Sharp generator stay on the Compose network.

For a manual deployment, put the three image references and
`PHOTO_IMPORT_DIRECTORY` in the remote `.env`, then run:

```bash
./scripts/prod-docker-up.sh --pull
```

The default `--pull` path uses the image references as supplied. Use immutable
`@sha256:` references for a reproducible deployment. `--build` is only for a
local production-image build; it builds backend, generator, and Astro while
pulling the fixed Nginx image.

The manual [GitHub Actions workflow](../.github/workflows/publish-containers.yml)
must be dispatched from `master`. It builds and publishes backend, generator,
and Astro images to GHCR, passes their digests plus the exact repository SHA to
`scripts/remote-deploy.sh`, and deploys over Tailscale SSH. The remote checkout
must be a clean `master` checkout owned and writable by `core`. Git runs
directly as `core`; the deployment script uses direct Docker access when
available and otherwise `core`'s passwordless `sudo` for Docker. The workflow
does not build static Astro output or bundle photos. For an existing checkout
previously updated as `root`, repair ownership once before the next deployment:

```bash
sudo chown -R core:core /var/home/deploy-user/photo-portfolio
```

## Syncing the import directory

Copy `scripts/photo-sync.conf.example` to the ignored local file
`scripts/photo-sync.conf`. Configure:

- `SSH_TARGET`, `SSH_PORT`, and optional `SSH_IDENTITY_FILE`;
- `SOURCE_DIRECTORY`, the local library root;
- `REMOTE_IMPORT_DIRECTORY`, the path mounted at `/imports` in Compose; and
- `EXCLUDED_DIRECTORIES`, root-relative folders to ignore.

Run `./scripts/photo-sync.sh --dry-run` first. Normal sync is non-destructive;
it does not delete remote files. Add `--delete` only when the source should
remove matching files from the remote import directory. Excluded directories
are protected from deletion. After rsync completes, the generator—not the
sync script—validates files, fingerprints changed photos, uploads originals or
thumbnails, and publishes the affected directory scope.

## Restart behavior

The generator persists a per-directory metadata manifest (file names, sizes,
timestamps, and file metadata), source fingerprints, stable photo identities,
Garage keys, thumbnail versions, and per-photo upload completion in its atomic
state file. Postgres generation rows record the matching scoped publication.
Restarting after a completed generation compares directory metadata and skips
unchanged directories without opening their image contents. Restarting during
a build resumes the same scoped generation; publication occurs only after
every expected photo in that scope is staged.

The state file is the generator's durable progress record, not a cache that can
be discarded casually. The Compose health check only confirms that the file
exists; it does not mean reconciliation is complete. Inspect it directly:

```bash
docker compose -f docker-compose.prod.yml exec generator \
  node --input-type=module -e 'import { readFile } from "node:fs/promises"; const state = JSON.parse(await readFile("/state/generator-state.json", "utf8")); console.log({ photos: Object.keys(state.photos ?? {}).length, published: state.published, manifestReady: state.manifestReady, lastError: state.lastError ?? null })'
```

Generator logs are structured JSON. `GENERATOR_LOG_LEVEL=info` reports
startup, watcher readiness, target scopes, progress, publication, and errors.
Set `GENERATOR_LOG_LEVEL=debug` in the deployment environment and recreate the
generator for per-photo scan, media reuse/upload, and database-stage events.

## CPU compatibility and warning suppression

The generator image sets `VIPS_NOVECTOR=1` before Sharp starts. The production
host's exposed CPU feature set does not satisfy the SIMD baseline compiled into
Sharp's bundled libvips/Highway library, so disabling libvips vector dispatch
prevents this warning and keeps the fallback path explicit:

```text
Warn at targets.cc:761: CPU supports 0x6000000000004000, software requires 0x4000000000005000
```

This costs some SIMD acceleration but avoids repeated native-runtime noise and
is safer for the current Fedora CoreOS host than compiling or deploying a CPU-
specific image. Do not remove the override unless the replacement host's CPU
feature set has been verified against the Sharp/libvips build.

After publication, matching directory metadata lets later restarts skip
unchanged image contents and uploads. Investigate only if the photo count stops,
`lastError` is set, the process exits, or the container is OOM-killed.

## Rollback

Stop or disable the generator first if its state or source input is suspect,
then restore the previous repository revision and matching backend, generator,
and Astro image digests. Do not remove `auth_db_data`, `garage_data`, or
`generator_state`. The previous active catalog remains selected until
`PublishGeneration` commits, so failed or abandoned generations are safe to
inspect and discard later.

## Current deployment boundary

The migration removed Astro static content generation, bundled photo assets,
Nginx static-site publication, the `static_site` volume, release-readiness
checks, and the old frontend photo-sync target. Production Nginx remains as a
reverse proxy in front of Astro. Astro remains the SSR page renderer, Go
provides minimal JSON/API and catalog-resolved media endpoints, and Sharp
remains an independently deployable Node service.
