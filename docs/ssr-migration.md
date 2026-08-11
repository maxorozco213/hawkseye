# SSR migration runbook

## Cutover checklist

1. Back up the Postgres and Garage volumes and the import directory.
2. Deploy the generation-aware backend and run its migrations.
3. Update the remotely managed Cloudflare Tunnel origin to
   `http://frontend:4321`, then confirm Astro SSR, `/healthz`, password login,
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

The generator persists the source fingerprint, stable photo identity, Garage
keys, thumbnail version, and per-photo upload completion in Postgres-backed
generation rows and an atomic state file. Restarting after a completed
generation reuses all unchanged media. Restarting during a build resumes the
same generation; publication occurs only after every expected photo is staged.

## Rollback

Stop the generator first, then restore the previous backend image and compose
revision. Do not remove `auth_db_data`, `garage_data`, or `generator_state`.
The previous active catalog remains selected until `PublishGeneration` commits,
so failed or abandoned generations are safe to inspect and discard later.

## Removed static pipeline

The migration removes Astro static content generation, bundled photo assets,
the frontend Nginx image, the `static_site` volume, release readiness checks,
and the old frontend photo-sync target. Astro remains the SSR page renderer;
Go provides minimal JSON/API and media endpoints, while Sharp remains an
independently deployable Node service.
