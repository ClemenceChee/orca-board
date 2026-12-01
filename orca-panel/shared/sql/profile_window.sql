-- Profiles: the CTE 'win', the last ?2 runs created at or before run ?1 (so an old run is compared
-- with what came before it, not with later runs). Every profile_* query below follows it.
WITH win AS (
  SELECT r.id FROM runs r,
         (SELECT strftime('%Y-%m-%d %H:%M:%f', created_at) AS c, id FROM runs WHERE id = ?) cur
   WHERE strftime('%Y-%m-%d %H:%M:%f', r.created_at) < cur.c
      OR (strftime('%Y-%m-%d %H:%M:%f', r.created_at) = cur.c AND r.id <= cur.id)
   ORDER BY strftime('%Y-%m-%d %H:%M:%f', r.created_at) DESC, r.id DESC LIMIT ?
)
