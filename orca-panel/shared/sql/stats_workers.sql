-- Stats: one row per dispatch with its state, agent and run time in whole seconds. ?1: run id.
SELECT dc.id, dc.retry_of_dispatch_id, dc.creator_dispatch_id, wd.state,
       json_extract(wd.start_options, '$.launch.effective.agent') AS agent,
       CAST(round((julianday(dc.completed_at) - julianday(coalesce(dc.dispatched_at, dc.created_at))) * 86400)
            AS INTEGER) AS dur
  FROM dispatch_contexts dc LEFT JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
 WHERE dc.run_id = ?
