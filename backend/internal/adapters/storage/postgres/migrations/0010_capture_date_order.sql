CREATE INDEX photos_captured_at_id_idx
    ON photos (captured_at DESC NULLS LAST, id DESC);
