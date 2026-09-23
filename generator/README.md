# Photo generator

The generator scans the photo library, creates thumbnails, and publishes catalog
updates to the backend. Setup and usage are documented in the [project README](../README.md).

## Source layout

| Directory | Responsibility |
| --- | --- |
| `src/cli/` | Command entry points: watch, publish, featured publication, and manifest checking/planning/sync |
| `src/library/` | Local photo discovery, metadata scanning, featured configuration, and exclusions |
| `src/publishing/` | Reconciliation, backend communication, production manifests, and persisted generator state |
| `src/shared/` | Shared types and logging |

Start with `src/cli/watch.ts` for watch mode or `src/cli/publish.ts` for one-shot
publication. Both use `PhotoGenerator` in `src/publishing/generator.ts`.

From this directory, use `pnpm start`, `pnpm run publish`, `pnpm run publish-featured`,
and `pnpm run sync-manifest`. The local publisher wrapper in `../scripts/` handles
production connection setup and invokes these commands.

## Validation

```bash
pnpm typecheck
pnpm test
```

Tests live in `tests/` and use temporary photo libraries and fake services.
