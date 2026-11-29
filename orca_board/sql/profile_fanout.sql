-- Profiles: widest fan-out and deepest worker of each earlier run in 'win'. Follows
-- profile_window; ?3: the focused run id (left out).
SELECT r.id,
       (SELECT max(n) FROM (SELECT count(*) AS n FROM tasks WHERE run_id = r.id
                             GROUP BY coalesce(parent_id, ''))) AS tasks_wide,
       (SELECT max(n) FROM (SELECT count(*) AS n FROM dispatch_contexts WHERE run_id = r.id
                               AND creator_dispatch_id IS NOT NULL GROUP BY creator_dispatch_id))
         AS spawn_wide,
       (SELECT max(depth) FROM dispatch_contexts WHERE run_id = r.id) AS deepest
  FROM runs r WHERE r.id IN (SELECT id FROM win) AND r.id <> ?
