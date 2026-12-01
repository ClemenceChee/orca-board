-- Profiles: CTE 'd', one row per dispatch of the runs in 'win': who ran it, the kind of task, whether
-- it finished or failed, and its run time in whole seconds when it finished well. {scope} is replaced
-- by '' or by ' AND dc.run_id = ?' (only the focused run). Follows profile_window and ', '.
d AS (
  SELECT dc.id, dc.run_id,
         coalesce(json_extract(wd.start_options, '$.launch.effective.agent'), 'unknown') AS agent,
         title_pattern(coalesce(t.task_title, t.display_name)) AS pattern,
         coalesce(t.task_title, t.display_name) AS title,
         (dc.completed_at IS NOT NULL OR dc.status IN ('completed', 'failed')
          OR wd.state IN ('succeeded', 'failed', 'stopped', 'abandoned', 'stop_unknown')) AS finished,
         (dc.status = 'failed' OR wd.state = 'failed') AS failed,
         CASE WHEN dc.completed_at IS NOT NULL AND NOT (dc.status = 'failed' OR wd.state = 'failed')
              THEN CAST(round((julianday(dc.completed_at) - julianday(coalesce(dc.dispatched_at, dc.created_at)))
                              * 86400) AS INTEGER) END AS dur
    FROM dispatch_contexts dc
    LEFT JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
    LEFT JOIN tasks t ON t.id = dc.task_id
   WHERE dc.run_id IN (SELECT id FROM win){scope}
)
