CREATE TABLE catalog_revision (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    revision BIGINT NOT NULL CHECK (revision >= 1)
);

INSERT INTO catalog_revision (id, revision)
VALUES (1, 1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE photo_generations
    ADD COLUMN generation_mode TEXT NOT NULL DEFAULT 'replace'
        CHECK (generation_mode IN ('replace', 'append', 'delta')),
    ADD COLUMN expected_catalog_revision BIGINT
        CHECK (expected_catalog_revision IS NULL OR expected_catalog_revision >= 1),
    ADD COLUMN expected_deletions INTEGER NOT NULL DEFAULT 0
        CHECK (expected_deletions >= 0);

CREATE TABLE generation_deletions (
    generation_id TEXT NOT NULL REFERENCES photo_generations(id) ON DELETE CASCADE,
    source_path TEXT NOT NULL,
    PRIMARY KEY (generation_id, source_path)
);

CREATE INDEX generation_deletions_source_path_idx
    ON generation_deletions (source_path);
