# Photo Portfolio Backend

The Go backend is the private API, catalog, and media runtime behind the Astro
SSR frontend. It owns access control, Postgres catalog queries, generation
publication, paginated JSON, and Garage streaming. It renders only the access
login form; portfolio page HTML and browser JavaScript remain in Astro.

## Routes

- `GET /healthz` — dependency health check.
- `GET /access/login`, `POST /access/login`, `POST /access/logout` — shared
  password gate.
- `GET /access/check` — authenticated access probe.
- `GET /api/v1/portfolio/home`, `/api/v1/portfolio/albums`,
  `/api/v1/portfolio/albums/{path...}`, and `/api/v1/portfolio/search` — Astro
  page-data endpoints. They accept `page` and `pageSize`; search also accepts
  `q`. The short `GET /api/photos` endpoint handles browser pagination and
  accepts `album`, `q`, `page`, and `pageSize`.
- `GET|HEAD /media/original/{key...}` and `/media/thumbnail/{key...}` —
  authenticated catalog-resolved Garage media with ETags and private immutable
  cache headers. The URL key is validated and resolved through Postgres before
  Garage is opened; it is not a filesystem path.
- `GET /api/v1/photos`, `PUT /api/v1/photos/index`, `POST /api/v1/photos`, and
  `PUT|HEAD|GET|DELETE /api/v1/photos/{key...}` — compatibility photo API and
  original reads. The current generator uses `/private/v1/*` instead.
- `/private/v1/*` — generator-only catalog, object, and generation endpoints;
  protected by `X-Portfolio-Password` on the Compose network. These endpoints
  stage scoped generations and publish them atomically; they are not browser
  APIs.

Generator writes also require the global token returned by
`POST /private/v1/publication-lease`. The generator renews the token with `PUT`
and releases it with `DELETE`. A competing acquisition returns `409` without
waiting. The five-minute Postgres lease expires after an interrupted run.

Every route except `/healthz` and `/access/*` requires authentication. The
`SITE_PASSWORD` cookie and `X-Portfolio-Password` header retain unrestricted
operator access. Passwords from `album-access.json` receive an HTTP-only,
30-day cookie that can read only portfolio pages, pagination, and authorized
media. Each album grant includes that path and its descendants; ancestors are
visible only for navigation. All authenticated visitors can view and open the
complete featured gallery.

The browser login allows five attempts per client every five minutes. In the
production Cloudflare deployment, the client key comes from
`CF-Connecting-IP` when it contains a valid IP address; otherwise it uses the
backend's direct TCP peer.
Arbitrary `X-Forwarded-For` values are not trusted. Keep the backend private
behind the documented proxy path so clients cannot inject Cloudflare headers
directly.

## Configuration

Required: `SITE_PASSWORD`, `ACCESS_COOKIE_SECRET` (at least 32 characters),
`GARAGE_ACCESS_KEY`, and `GARAGE_SECRET_KEY`. Generate the cookie secret once,
store it with the deployment secrets, and keep it stable across restarts.
Rotating it signs every browser out.

Optional values include `AUTH_HTTP_PORT` (`4000`), `AUTH_DATABASE_URL`,
`AUTH_LOG_LEVEL`, `AUTH_SHUTDOWN_TIMEOUT_SECONDS`, `GARAGE_S3_ENDPOINT`,
`GARAGE_S3_REGION`, and `GARAGE_BUCKET` (`photos`). The backend also reads the
optional `/config/album-access.json` file. Create it on the host with mode
`0640`, owned by the deployment user's group; the repository ignores this file
and does not provide a tracked copy:

```bash
install -d -m 0750 config
```

```json
{
  "grants": [
    {
      "name": "album-viewer",
      "password": "replace-me",
      "albums": ["portfolio/sample", "events/demo"]
    },
    {
      "name": "all-albums-viewer",
      "password": "replace-me-all-albums",
      "allAlbums": true
    },
    {
      "name": "home-viewer",
      "password": "replace-me-too",
      "homeOnly": true
    }
  ]
}
```

```bash
chmod 0640 config/album-access.json
```

The JSON file contains plaintext passwords. Keep it outside version control,
limit host access to the deployment user/group, and use unique generated
passwords rather than the placeholders above.

Each album path grants that filesystem album subtree. Restart the backend after
changing grants. `SITE_PASSWORD` remains the unrestricted owner and
generator/admin credential. A grant with `allAlbums: true` and no `albums`
gets read-only access to the complete portfolio and media, but does not get
operator or generator routes. Production adds `${HOST_GID:-1000}` to the backend
container so its non-root process can read the group-protected file; set
`HOST_GID` when the deployment user's primary group uses another numeric ID.
Scoped album, search, cover, count, and photo-page queries apply these paths in
Postgres before pagination. Counts and covers include only photos inside a
granted subtree, including when they are shown on a navigation ancestor;
authorization never depends on frontend filtering. After PostgreSQL connects,
startup logs a warning for each configured album path that is absent from the
active catalog. Missing paths do not prevent startup, so album imports and
renames can be deployed independently.

A grant with `"homeOnly": true` must omit `albums`. It can load only the home
portfolio payload and featured original/thumbnail media; album, search, and
pagination endpoints return `403`. The home payload tells the frontend to hide
its navigation links.

Migrations are embedded in the binary and run when Postgres connects. The
generation-aware schema preserves existing Garage `storage_key` values while
adding source paths, immutable media keys, fingerprints, dimensions, stable
photo identities, directory state, and staged generation state. A failed
generation leaves the previously published catalog active.

The publication-lease migration only adds its lease table. Older binaries
ignore this table during rollback, so existing catalog data does not change.

The filesystem-album migration backfills existing photos and builds its lookup
index transactionally. Its lock wait is capped at five seconds and its total
execution at five minutes; exceeding either limit rolls the migration back.
For unusually large catalogs, deploy during a quiet write window and retain a
database backup. Normal portfolio reads can continue during the backfill.

## Local checks

```bash
gofmt -w ./cmd ./internal
go test ./...
go build ./...
```

The backend image has no portfolio template or static-asset bundle. Astro
builds its SSR server separately, and photo bytes are resolved only through
the authenticated catalog-backed media routes. The backend does not run Astro,
perform static generation, or read the import directory.
