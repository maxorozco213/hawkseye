# Extract Production Garage from the Compose Stack

## Summary

Keep the embedded single-node Garage service for development and integration tests. Production will connect to a separately hosted, distributed S3-compatible instance through a supplied local-IP URL. The application will not deploy or manage Garage in production.

Preserve existing object keys and Postgres catalog references; no database schema or HTTP API changes are required.

## Key Changes

- Add neutral configuration variables:

  `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_ACCESS_KEY`, `OBJECT_STORAGE_SECRET_KEY`, and `OBJECT_STORAGE_BUCKET`.

- Support existing `GARAGE_*` variables as temporary aliases, with `OBJECT_STORAGE_*` taking precedence. Remove the application’s hard-coded `http://garage:3900` default; development Compose supplies that local default explicitly.

- Keep the existing S3 client, path-style requests, `BlobStore` interface, health check, object keys, and generator behavior unchanged.

- Development Compose retains:
  - `garage` service
  - `garage_data` volume
  - local Garage configuration and health dependency
  - Garage RPC/admin/metrics secrets

- Production Compose removes:
  - the `garage` service
  - `garage_data`
  - Garage ports and health dependency
  - Garage RPC/admin/metrics environment variables

  Production backend configuration must require the external endpoint and all S3 connection values. Use the supplied VM/local-IP address, never `localhost` or the Compose service name.

- Update `prod-docker-up.sh` to start production without Garage and retain the old volume rather than deleting it. Do not use `docker compose down -v` during migration.

## Cutover and Rollback

1. Provision the external distributed instance with the target bucket, region, scoped access credentials, replication, and backups. Confirm the production backend container can reach its S3 endpoint.

2. Back up Postgres, the existing Garage volume, and the import directory.

3. Freeze the generator and any direct object writes. Copy the existing bucket through the S3 API, preserving exact object keys and content types. Run a final delta copy before cutover.

4. Verify object counts, sizes, and every catalog-referenced original/thumbnail key. Deploy the new production configuration and confirm `/healthz`, authentication, SSR pages, media reads, and generator publication.

5. Retain the old Garage volume, legacy environment values, and previous image/repository revision through the maintenance-window rollback period.

6. Before external writes resume, rollback is performed by restoring the previous revision and starting its embedded Garage against the retained volume. After external writes begin, rollback requires a reverse object sync or backup restore; dual-write synchronization is intentionally out of scope.

## Tests and Acceptance

- Add configuration tests for new-variable precedence, legacy aliases, and missing endpoint/credential failures.
- Validate that development Compose still renders and starts Garage.
- Validate that production Compose contains no Garage service, volume, dependency, or deployment secret.
- Keep the existing local Garage smoke test for generation, restart, media serving, moves, replacements, and deletion.
- Perform a manual production-like test against the supplied VM IP, verifying remote `HeadBucket`, `/healthz`, media reads, uploads/deletes through the generator, and restart behavior.
- Update the README, backend configuration documentation, and deployment runbook with the external S3 contract, network requirements, data-copy procedure, and rollback steps.

## Assumptions

- The external service provides an endpoint, region, bucket, access key, and secret key—not only a URL.
- The endpoint is reachable from the Docker network and supports the existing S3 operations.
- The current logging changes and deleted `docker-compose.test.yml` in the working tree are unrelated and remain outside this migration.
