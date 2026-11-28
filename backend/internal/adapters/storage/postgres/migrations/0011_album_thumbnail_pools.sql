-- A photo can belong to several albums. Keep each album's candidates grouped
-- by their actual filesystem path so the same index serves restricted viewers.
CREATE MATERIALIZED VIEW album_thumbnail_pools AS
SELECT pa.album_id, p.filesystem_album_path,
       count(*) AS photo_count,
       min(p.captured_at) AS first_capture,
       max(p.captured_at) AS last_capture,
       count(*) FILTER (WHERE p.thumbnail_key <> '') AS thumbnail_count,
       array_agg(p.id ORDER BY p.id) FILTER (WHERE p.thumbnail_key <> '') AS photo_ids
FROM photo_albums pa
JOIN photos p ON p.id = pa.photo_id
GROUP BY pa.album_id, p.filesystem_album_path;

CREATE UNIQUE INDEX album_thumbnail_pools_album_path_idx
    ON album_thumbnail_pools (album_id, filesystem_album_path);

-- Each permitted pool owns a range of slots proportional to its size. A
-- single draw in [0, 1) gives every eligible thumbnail the same probability.
CREATE FUNCTION album_thumbnail_pick(target_album bigint, grants text[], draw double precision)
RETURNS TABLE (photo_count bigint, cover_photo_id bigint, first_capture timestamptz, last_capture timestamptz)
LANGUAGE sql STABLE ROWS 1 AS $$
    WITH visible AS (
        SELECT pool.*,
               sum(pool.thumbnail_count) OVER (ORDER BY pool.filesystem_album_path) AS end_slot,
               floor(draw * sum(pool.thumbnail_count) OVER ())::bigint AS picked_slot
        FROM album_thumbnail_pools pool
        WHERE pool.album_id = target_album AND (grants IS NULL OR EXISTS (
            SELECT 1 FROM unnest(grants) AS granted(path)
            WHERE pool.filesystem_album_path = granted.path
               OR starts_with(pool.filesystem_album_path, granted.path || '/')
        ))
    )
    SELECT coalesce(sum(visible.photo_count), 0)::bigint,
           max(photo_ids[(picked_slot - end_slot + thumbnail_count + 1)::integer])
               FILTER (WHERE picked_slot >= end_slot - thumbnail_count AND picked_slot < end_slot),
           min(visible.first_capture), max(visible.last_capture)
    FROM visible
$$;
