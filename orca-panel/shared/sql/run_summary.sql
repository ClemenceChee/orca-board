-- One row per run with its counts and last activity. The reader appends
-- ORDER_RUNS (all runs) or ' WHERE r.id = ?' (one run).
SELECT r.id, r.objective, r.coordinator_handle, r.created_at, r.updated_at,
       strftime('%Y-%m-%d %H:%M:%f', r.created_at) AS created_key,
       (SELECT json_group_array(h.terminal_handle)
          FROM (SELECT terminal_handle FROM run_coordinator_handles
                 WHERE run_id = r.id ORDER BY first_bound_at) h) AS coordinator_handles,
       (SELECT json_group_object(status, n)
          FROM (SELECT status, count(*) AS n FROM tasks WHERE run_id = r.id GROUP BY status)) AS task_counts,
       (SELECT count(*) FROM dispatch_contexts dc
          JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
         WHERE dc.run_id = r.id AND wd.state IN ('starting', 'ready', 'stopping')) AS active_workers,
       (SELECT count(*) FROM decision_gates g
         WHERE g.run_id = r.id AND g.status = 'pending') AS pending_gates,
       (SELECT max(t) FROM (
            SELECT max(strftime('%Y-%m-%d %H:%M:%f', m.created_at)) AS t FROM messages m
             WHERE m.run_id = r.id
            UNION ALL SELECT max(strftime('%Y-%m-%d %H:%M:%f', t.created_at)) FROM tasks t
             WHERE t.run_id = r.id
            UNION ALL SELECT max(strftime('%Y-%m-%d %H:%M:%f', d.created_at)) FROM dispatch_contexts d
             WHERE d.run_id = r.id)) AS last_activity
  FROM runs r
