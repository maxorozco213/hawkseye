ALTER TABLE photos RENAME COLUMN source_path TO storage_key;

ALTER TABLE photos
    ADD COLUMN content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    ADD COLUMN byte_size BIGINT NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
    ADD COLUMN featured BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE albums ADD COLUMN path TEXT;
UPDATE albums SET path = slug WHERE path IS NULL;
ALTER TABLE albums ALTER COLUMN path SET NOT NULL;
ALTER TABLE albums ADD CONSTRAINT albums_path_key UNIQUE (path);
