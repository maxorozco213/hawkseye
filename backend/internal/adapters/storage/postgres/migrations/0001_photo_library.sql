CREATE TABLE photos (
    id BIGSERIAL PRIMARY KEY,
    source_path TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    alt_text TEXT NOT NULL DEFAULT '',
    description TEXT,
    captured_at TIMESTAMPTZ,
    location TEXT,
    width INTEGER CHECK (width IS NULL OR width > 0),
    height INTEGER CHECK (height IS NULL OR height > 0),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE albums (
    id BIGSERIAL PRIMARY KEY,
    parent_id BIGINT REFERENCES albums(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE NULLS NOT DISTINCT (parent_id, slug)
);

CREATE TABLE tags (
    id BIGSERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE photo_albums (
    photo_id BIGINT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    album_id BIGINT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position INTEGER CHECK (position IS NULL OR position >= 0),
    PRIMARY KEY (photo_id, album_id)
);

CREATE INDEX photo_albums_album_position_idx
    ON photo_albums (album_id, position, photo_id);

CREATE TABLE photo_tags (
    photo_id BIGINT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    tag_id BIGINT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (photo_id, tag_id)
);

CREATE INDEX photo_tags_tag_id_idx ON photo_tags (tag_id, photo_id);

CREATE TABLE photo_likes (
    photo_id BIGINT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    client_token TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (photo_id, client_token)
);

CREATE INDEX photo_likes_created_at_idx ON photo_likes (created_at DESC);
