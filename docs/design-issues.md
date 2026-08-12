# Current design notes

The runtime is intentionally split into three independently deployable pieces:
Astro owns request-time portfolio HTML and browser assets, Go owns access,
catalog JSON, and catalog-resolved Garage media, and Node owns filesystem
reconciliation and Sharp work. Astro and the generator communicate with Go
over authenticated private HTTP endpoints; Go does not render portfolio HTML.

Generation publication is the consistency boundary. Originals and thumbnails
are written before publication, catalog rows are staged in Postgres, and one
transaction switches the active generation. A failure must never delete the
currently active catalog or overwrite an active changed object; changed media
therefore uses a generation staging key.

The import directory and the generator's atomic state file are the sync source
of truth. Directory metadata is compared first, so unchanged directories do
not incur image reads. A divergence queues only its directory scope; the
generator records progress after each staged photo and publishes only after
that scope is complete. A failed scope leaves the previous active catalog
serving.

Operational details belong in the migration/operations runbook rather than a
static build pipeline. See [ssr-migration.md](ssr-migration.md) for deployment,
photo sync, restart, logging, rollback, and cutover checks.
