-- Change cursors of the whole database, normalised timestamps ('' when a table is empty).
SELECT (SELECT coalesce(max(sequence), 0) FROM messages) AS message_seq,
       (SELECT max(max(coalesce(strftime('%Y-%m-%d %H:%M:%f', created_at), '')),
                   max(coalesce(strftime('%Y-%m-%d %H:%M:%f', completed_at), '')))
          FROM tasks) AS task_ts,
       (SELECT max(max(coalesce(strftime('%Y-%m-%d %H:%M:%f', created_at), '')),
                   max(coalesce(strftime('%Y-%m-%d %H:%M:%f', dispatched_at), '')),
                   max(coalesce(strftime('%Y-%m-%d %H:%M:%f', completed_at), '')))
          FROM dispatch_contexts) AS dc_ts,
       (SELECT max(coalesce(strftime('%Y-%m-%d %H:%M:%f', updated_at), '')) FROM worker_dispatches) AS wd_ts,
       (SELECT max(coalesce(strftime('%Y-%m-%d %H:%M:%f', updated_at), '')) FROM worker_presence) AS wp_ts,
       (SELECT max(max(coalesce(strftime('%Y-%m-%d %H:%M:%f', created_at), '')),
                   max(coalesce(strftime('%Y-%m-%d %H:%M:%f', resolved_at), '')))
          FROM decision_gates) AS gate_ts,
       (SELECT max(max(coalesce(strftime('%Y-%m-%d %H:%M:%f', created_at), '')),
                   max(coalesce(strftime('%Y-%m-%d %H:%M:%f', updated_at), '')))
          FROM runs) AS run_ts
