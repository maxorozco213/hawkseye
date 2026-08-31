# SSR migration and operations runbook

## Cutover checklist

1. Back up the Postgres and Garage volumes and the import directory.
2. Deploy the generation-aware backend and run its migrations.
3. Update the remotely managed Cloudflare Tunnel origin to
   `http://frontend:4321`, then confirm Nginx, Astro SSR, `/healthz`, password
   login, `/`, `/albums/`, `/search` redirect, and one original/thumbnail
   media request.
4. Transfer the local photo library into `PHOTO_IMPORT_DIRECTORY` using the
   [photo sync instructions](../README.md#how-photo-sync-works), then review
   the destination and excludes before the real sync.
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
Go, Postgres, Garage, the Sharp generator, and Grafana Alloy stay on the
Compose network. The authenticated SMB service publishes TCP `445` only on the
host's verified Tailscale IPv4 address and writes to the external import bind
mount. Alloy reads the host Docker socket and forwards this Compose project's
container logs to the connection URL in
`SYSTEM_HEALTH_HUB_CONNECTION_URL` using `SYSTEM_HEALTH_HUB_API_KEY`.

For a manual deployment, create the external import directory first, then put
the three image references, `PHOTO_IMPORT_DIRECTORY`, `SMB_PASSWORD`,
`SMB_UID`, `SYSTEM_HEALTH_HUB_CONNECTION_URL`, and
`SYSTEM_HEALTH_HUB_API_KEY` in the remote `.env`. Run:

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
must be a clean `master` checkout owned and writable by the deployment user. Git
runs directly as that user; the deployment script uses direct Docker access
when available and otherwise the deployment user's passwordless `sudo` for
Docker. The workflow
does not build static Astro output or bundle photos. For an existing checkout
previously updated as `root`, repair ownership once before the next deployment:

```bash
sudo chown -R deploy-user:deploy-user /var/home/deploy-user/photo-portfolio
```

## Syncing the import directory

Use the root [photo sync documentation](../README.md#how-photo-sync-works) for
the host-side transfer, dry-run/delete precautions, and generator lifecycle.
The production destination is the host path in `PHOTO_IMPORT_DIRECTORY`, which
is mounted read-write in SMB and read-only at `/imports` in the generator.
Normal deployments leave the production generator stopped while the local WSL
publisher is authoritative. After a complete SMB or rsync transfer, explicitly
hand authority back to the production generator, then wait until its state
reports `published: true`, `manifestReady: true`, and no `lastError` before
treating the sync as complete.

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

Alloy stores Docker log read positions in the `alloy_data` volume. Keep that
volume across deployments so a collector restart can resume from its previous
positions. Check `docker compose -f docker-compose.prod.yml logs alloy` if the
remote Loki endpoint is unreachable or rejects authentication.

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
