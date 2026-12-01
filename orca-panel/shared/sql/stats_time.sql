-- Stats: run start, last activity, first dispatch and the clock. ?1: run id.
SELECT r.created_at,
       (SELECT max(x) FROM (SELECT max(strftime('%Y-%m-%d %H:%M:%f', created_at)) AS x FROM messages WHERE run_id = r.id
          UNION ALL SELECT max(strftime('%Y-%m-%d %H:%M:%f', created_at)) FROM tasks WHERE run_id = r.id
          UNION ALL SELECT max(strftime('%Y-%m-%d %H:%M:%f', completed_at)) FROM tasks WHERE run_id = r.id
          UNION ALL SELECT max(strftime('%Y-%m-%d %H:%M:%f', created_at)) FROM dispatch_contexts WHERE run_id = r.id
          UNION ALL SELECT max(strftime('%Y-%m-%d %H:%M:%f', coalesce(resolved_at, created_at)))
                      FROM decision_gates WHERE run_id = r.id)) AS last,
       (SELECT min(strftime('%Y-%m-%d %H:%M:%f', coalesce(dispatched_at, created_at)))
          FROM dispatch_contexts WHERE run_id = r.id) AS first_dispatch,
       strftime('%Y-%m-%d %H:%M:%f', 'now') AS now
  FROM runs r WHERE r.id = ?
