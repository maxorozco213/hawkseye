# Design Issues and Future Iterations

This is the follow-up backlog from the photo-sync branch review. These are
design and operational risks to address in later iterations; they are separate
from the targeted correctness fixes made during the review.

## Photo synchronization

### 1. Cross-system publication is not transactional — high priority

One synchronization pass updates Garage, Postgres, generated Astro content, and
the static release in separate steps. A failure between those steps can produce
temporary mismatches. For example, the database or Garage object may be updated
while the old static release is still live, or an uploaded object may become an
orphan if catalog indexing fails.

Possible follow-ups:

- Add a durable sync journal or outbox for uploads, catalog updates, deletions,
  and publication state.
- Expose a generation/version identifier from the API and static site so they
  can be compared.
- Keep old originals until the corresponding static release is safely replaced,
  then garbage-collect them.

### 2. Filesystem events are not a complete durability mechanism — high priority

Chokidar avoids recurring full-library polling, but native events can be lost on
NFS, network shares, container mounts, or after inotify limits are reached. The
worker only performs a full reconciliation at startup and after observed events.

Possible follow-ups:

- Add a low-frequency safety reconciliation separate from the normal event path.
- Monitor inotify usage and make the watcher limit an explicit deployment
  requirement.
- Provide a manual or authenticated “reconcile now” operation.

### 3. Health has no freshness or progress signal — medium priority

The worker now records reconciliation errors and becomes unhealthy until a
retry succeeds. Its file-based health state still cannot report active progress,
the age of the last successful publication, or a hung operation that has not
failed yet.

Possible follow-ups:

- Record the last successful sync time and last error.
- Add metrics or a health endpoint with freshness and queue state.
- Make deployment/monitoring distinguish “serving the last good release” from
  “actively synchronized.”

### 4. Empty or missing imports are destructive by design — high priority

The import directory is authoritative. An empty directory removes the catalog,
Garage originals, generated content, and static photos. This matches the
current requirement, but an accidentally missing bind mount can look like an
empty library.

Possible follow-ups:

- Add an opt-in startup confirmation or deployment flag for destructive empty
  reconciliation.
- Require a marker file in the import root before allowing an empty-library
  deletion.
- At minimum, alert when the photo count drops sharply.

### 5. Remote operations can stall indefinitely — medium priority

The Node `fetch` calls and the child scanner/build processes do not have explicit
operation deadlines. A hung backend, Garage request, Sharp operation, or Astro
build can keep the worker in its syncing state indefinitely.

Possible follow-ups:

- Apply per-request abort timeouts to Garage/API calls.
- Add an overall timeout to each scan and static build.
- Preserve the previous release and retry after timeout, as with other failures.

### 6. Full-library and full-catalog work will become expensive — medium priority

The watcher fingerprints the import tree and frontend source for each sync. The
backend lists the full catalog before deletion, and catalog indexing performs
many per-row Postgres operations. Large deletion batches can approach the HTTP
request and server timeout limits.

Possible follow-ups:

- Track changed paths and send incremental catalog operations where practical.
- Add a repository method that lists only storage keys for deletion checks.
- Batch Postgres writes and deletions.
- Stream originals instead of reading each file fully into Node memory.

### 7. Release cleanup is aggressive — medium priority

After a successful switch, all superseded releases are removed immediately.
Browsers holding an older HTML page can then request assets that no longer
exist.

Possible follow-ups:

- Retain one or two previous releases, or use a short time-based retention
  window.
- Clean old releases asynchronously after the new release is stable.

### 8. Move identity and remote verification are intentionally approximate —
medium priority

Move-safe asset identities hash the file size plus the first and last 64 KiB.
This is faster than hashing every byte, but a middle-only change can collide.
Garage recovery checks object size, not content integrity.

Possible follow-ups:

- Use a full content hash for high-value libraries or when a sampled identity is
  ambiguous.
- Store and verify a content checksum or Garage ETag.
- Keep the current sampled identity as a fast path, followed by confirmation
  before reuse.

### 9. Orphaned Garage objects cannot be discovered universally — medium priority

The worker can remove objects known through Postgres or its scan manifest. An
object that is known to neither—such as one uploaded before a failed catalog
update—cannot be found by the current reconciliation logic.

Possible follow-ups:

- Add a privileged Garage object listing and garbage-collection job.
- Keep upload/index operations in a durable journal until acknowledged.

### 10. Shutdown is not fully coordinated — low priority

The watcher closes its filesystem watchers on SIGTERM, but it does not explicitly
cancel and await an active scan or Astro child process. Container shutdown may
therefore interrupt work after remote state has already changed.

Possible follow-ups:

- Propagate an abort signal to the child process and active HTTP requests.
- Wait for the current operation up to a bounded grace period before exiting.

### 11. Generated curation has an awkward ownership and trigger model — medium
priority

Featured Markdown is watched and republishes the site. Generated album Markdown
preserves manual fields, but edits to it do not independently trigger a
publication. Production containers may also create new bind-mounted content as
root when using a rootful Docker daemon.

Possible follow-ups:

- Move curated Featured and album metadata into a dedicated, clearly owned
  configuration directory.
- Watch curated album files separately from generated files.
- Add an explicit ownership/permission strategy for production bind mounts.

### 12. Deployment integration is no longer covered by CI — known tradeoff

The deployment-validation CI job was removed intentionally. That leaves Compose
merging, image startup, Nginx configuration, shared-volume publication, and
deployment-script behavior outside the regular CI checks.

Possible follow-ups:

- Keep the job removed but run a scheduled or manually dispatched deployment
  smoke test.
- Store the local validation commands in a reusable script so CI and operators
  exercise the same checks.

## Gallery and page layout

These items are existing UI follow-ups and are not introduced by the photo-sync
service.

### 13. Nested album pages need explicit album and photo sections

On a page containing child albums and direct photos, the child album grid is
currently rendered before the photo search bar/gallery. The page also lacks a
separate `Photos` section heading. This can make the album grid appear detached
from the search controls.

Possible follow-ups:

- Render the search bar before the child-album link/grid where appropriate.
- Keep the album grid under an `Albums` heading and put the gallery under a
  matching `Photos` heading.
- Preserve the current card and gallery styling while changing only the section
  structure.

### 14. Mobile masonry collapses to one column too easily

The Pinterest-style CSS masonry uses a minimum column width of 220px. With
mobile page padding and column gaps, most phone widths produce one column, so
the gallery does not retain the intended Pinterest-like density.

Possible follow-ups:

- Use an explicit two-column mobile breakpoint with smaller thumbnails.
- Revisit the image `sizes` values so browser downloads match the smaller
  rendered columns.
- Check lightbox preload behavior after reducing thumbnail widths.

### 15. Sparse masonry galleries are not centered

The gallery occupies the full available width, while the album grid centers its
tracks. A sparse gallery therefore starts at the left edge instead of expanding
outward from the center as photos are added.

Possible follow-ups:

- Measure and center the active masonry columns, or use a layout component that
  exposes the number of columns and their width.
- Test one, two, and three-column states at phone, tablet, and desktop widths.
- Apply the same behavior to the home/Featured gallery and album galleries.
