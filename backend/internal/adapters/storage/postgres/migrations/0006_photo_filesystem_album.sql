ALTER TABLE photos
    ADD COLUMN filesystem_album_path TEXT NOT NULL DEFAULT '';

UPDATE photos p
SET filesystem_album_path = COALESCE((
    SELECT a.path
    FROM photo_albums pa
    JOIN albums a ON a.id = pa.album_id
    WHERE pa.photo_id = p.id AND a.source = 'filesystem'
    ORDER BY a.depth DESC, pa.position DESC
    LIMIT 1
), '');

CREATE INDEX photos_filesystem_album_path_idx
    ON photos (filesystem_album_path);
