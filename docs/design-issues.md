# Current design notes

The runtime is intentionally split into two independently deployable services:
Go owns request-time HTML/media delivery, while Node owns filesystem
reconciliation and Sharp work. They communicate over authenticated private
HTTP endpoints.

Generation publication is the consistency boundary. Originals and thumbnails
are written before publication, catalog rows are staged in Postgres, and one
transaction switches the active generation. A failure must never delete the
currently active catalog or overwrite an active changed object; changed media
therefore uses a generation staging key.

Operational follow-ups belong in the migration runbook rather than in a static
build pipeline. See [ssr-migration.md](ssr-migration.md) for restart, rollback,
and cutover checks.
