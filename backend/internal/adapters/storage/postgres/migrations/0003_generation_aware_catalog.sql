ALTER TABLE photos
    ADD COLUMN source_path TEXT,
    ADD COLUMN original_key TEXT,
    ADD COLUMN thumbnail_key TEXT NOT NULL DEFAULT '',
    ADD COLUMN source_fingerprint TEXT NOT NULL DEFAULT '',
    ADD COLUMN generation_id TEXT NOT NULL DEFAULT 'legacy',
    ADD COLUMN thumbnail_version TEXT NOT NULL DEFAULT '',
    ADD COLUMN photo_id TEXT NOT NULL DEFAULT '';

UPDATE photos
SET source_path = regexp_replace(storage_key, '^library/', ''),
    original_key = storage_key,
    photo_id = md5(storage_key)
WHERE source_path IS NULL OR original_key IS NULL OR photo_id = '';

ALTER TABLE photos
    ALTER COLUMN source_path SET NOT NULL,
    ALTER COLUMN original_key SET NOT NULL;

CREATE UNIQUE INDEX photos_original_key_key ON photos (original_key);
CREATE INDEX photos_source_fingerprint_idx ON photos (source_fingerprint);
CREATE INDEX photos_generation_id_idx ON photos (generation_id);

ALTER TABLE albums
    ADD COLUMN date TIMESTAMPTZ,
    ADD COLUMN end_date TIMESTAMPTZ,
    ADD COLUMN location TEXT,
    ADD COLUMN cover_key TEXT NOT NULL DEFAULT '',
    ADD COLUMN depth INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0),
    ADD COLUMN featured BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN source TEXT NOT NULL DEFAULT 'filesystem',
    ADD COLUMN tags JSONB NOT NULL DEFAULT '[]'::JSONB;

CREATE TABLE photo_generations (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('building', 'published', 'failed')),
    expected_photos INTEGER NOT NULL DEFAULT 0 CHECK (expected_photos >= 0),
    completed_photos INTEGER NOT NULL DEFAULT 0 CHECK (completed_photos >= 0),
    error TEXT,
    featured_title TEXT NOT NULL DEFAULT 'Featured',
    featured_subtitle TEXT NOT NULL DEFAULT 'A little bit of this, a little bit of that.',
    featured_photos JSONB NOT NULL DEFAULT '[]'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ
);

CREATE TABLE generation_photos (
    generation_id TEXT NOT NULL REFERENCES photo_generations(id) ON DELETE CASCADE,
    photo_id TEXT NOT NULL,
    source_path TEXT NOT NULL,
    original_key TEXT NOT NULL,
    thumbnail_key TEXT NOT NULL,
    source_fingerprint TEXT NOT NULL,
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    thumbnail_version TEXT NOT NULL,
    title TEXT NOT NULL,
    alt_text TEXT NOT NULL DEFAULT '',
    description TEXT,
    captured_at TIMESTAMPTZ,
    location TEXT,
    content_type TEXT NOT NULL,
    byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
    featured BOOLEAN NOT NULL DEFAULT FALSE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    tags JSONB NOT NULL DEFAULT '[]'::JSONB,
    album_paths JSONB NOT NULL DEFAULT '[]'::JSONB,
    status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'failed')),
    error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (generation_id, photo_id)
);

CREATE INDEX generation_photos_source_fingerprint_idx
    ON generation_photos (source_fingerprint);

CREATE TABLE generation_albums (
    generation_id TEXT NOT NULL REFERENCES photo_generations(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    parent_path TEXT,
    title TEXT NOT NULL,
    description TEXT,
    date TIMESTAMPTZ,
    end_date TIMESTAMPTZ,
    location TEXT,
    cover_key TEXT NOT NULL DEFAULT '',
    depth INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0),
    featured BOOLEAN NOT NULL DEFAULT FALSE,
    source TEXT NOT NULL DEFAULT 'filesystem',
    tags JSONB NOT NULL DEFAULT '[]'::JSONB,
    PRIMARY KEY (generation_id, path)
);

CREATE TABLE site_settings (
    name TEXT PRIMARY KEY,
    value JSONB NOT NULL DEFAULT '{}'::JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO site_settings (name, value)
VALUES ('featured', '{"title":"Featured","subtitle":"A little bit of this, a little bit of that.","photos":[]}'::JSONB)
ON CONFLICT (name) DO NOTHING;
