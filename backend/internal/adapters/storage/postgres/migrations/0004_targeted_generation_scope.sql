ALTER TABLE photo_generations
    ADD COLUMN scope_path TEXT NOT NULL DEFAULT '';

CREATE INDEX photo_generations_scope_path_idx
    ON photo_generations (scope_path);
