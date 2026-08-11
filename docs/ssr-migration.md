# SSR migration runbook

## Cutover checklist

1. Back up the Postgres and Garage volumes and the import directory.
2. Deploy the generation-aware backend and run its migrations.
3. Update the remotely managed Cloudflare Tunnel origin to
   `http://frontend:4321`, then confirm Nginx, Astro SSR, `/healthz`, password login,
   `/`, `/albums/`, `/search`, and one original/thumbnail media request.
4. Start the Sharp generator and wait for its durable state file.
5. Restart the generator and confirm the unchanged-library counters show zero
   original uploads and zero thumbnail regenerations.
6. Verify one added, changed, moved, and deleted source photo.
7. Confirm a failed generation leaves the old page/catalog and media serving.
8. Keep the previous image and catalog available as the rollback target until
   these checks are complete.

The repeatable local/CI check is `./scripts/test-ssr-migration.sh`. It uses an
isolated Compose project and removes only its temporary import directory and
named test volumes on exit.

## Restart behavior

The generator persists a per-directory metadata manifest (file names, sizes,
timestamps, and file metadata), source fingerprints, stable photo identities,
Garage keys, thumbnail versions, and per-photo upload completion in its atomic
state file. Postgres generation rows record the matching scoped publication.
Restarting after a completed generation compares directory metadata and skips
unchanged directories without opening their image contents. Restarting during
a build resumes the same scoped generation; publication occurs only after
every expected photo in that scope is staged.

## First-generation CPU warning

On a fresh `generator_state` volume, the generator scans every imported image
before it can publish its first manifest. Sharp's bundled libvips may repeat
this warning during that work:

```text
Warn at targets.cc:761: CPU supports 0x6000000000004000, software requires 0x4000000000005000
```

This comes from Google's Highway SIMD runtime dispatch used by the native image
stack. It means the host CPU does not provide the compiled baseline feature
set; the library falls back to a supported target. It is noisy, not a
generation failure. Do not restart the generator because of this warning.

Confirm progress from `/state/generator-state.json`. Completion requires
`published: true`, `manifestReady: true`, and no `lastError`; the Compose health
check only confirms that the state file exists and may become healthy while a
generation is still building:

```bash
docker compose -f docker-compose.prod.yml exec generator \
  node --input-type=module -e 'import { readFile } from "node:fs/promises"; const state = JSON.parse(await readFile("/state/generator-state.json", "utf8")); console.log({ photos: Object.keys(state.photos ?? {}).length, published: state.published, manifestReady: state.manifestReady, lastError: state.lastError ?? null })'
```

After publication, matching directory metadata lets later restarts skip
unchanged image contents and uploads. Investigate only if the photo count stops,
`lastError` is set, the process exits, or the container is OOM-killed.

## Rollback

Stop the generator first, then restore the previous backend image and compose
revision. Do not remove `auth_db_data`, `garage_data`, or `generator_state`.
The previous active catalog remains selected until `PublishGeneration` commits,
so failed or abandoned generations are safe to inspect and discard later.

## Removed static pipeline

The migration removes Astro static content generation, bundled photo assets,
Nginx static-site publication, the `static_site` volume, release readiness
checks, and the old frontend photo-sync target. Production Nginx remains as a
reverse proxy in front of Astro; Astro remains the SSR page renderer, Go
provides minimal JSON/API and media endpoints, and Sharp remains an
independently deployable Node service.
