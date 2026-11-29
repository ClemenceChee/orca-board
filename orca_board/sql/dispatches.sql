-- Dispatches (context, worker, model, presence) with their change timestamp. The reader appends the
-- run and since filters and ORDER_DISPATCHES.
SELECT dc.id, dc.run_id, dc.task_id, dc.status, wd.state, wd.stage, wd.last_error, wd.worktree_id,
       wd.agent_terminal_handle, dc.assignee_handle, dc.creator_dispatch_id, dc.retry_of_dispatch_id,
       dc.depth,
       json_extract(wd.start_options, '$.launch.effective.agent') AS agent,
       coalesce(json_extract(wd.start_options, '$.launch.effective.model'), df.model) AS model,
       wp.presence, wp.updated_at AS presence_at,
       dc.dispatched_at, dc.completed_at, dc.created_at, wd.updated_at,
       max(coalesce(strftime('%Y-%m-%d %H:%M:%f', dc.created_at), ''),
           coalesce(strftime('%Y-%m-%d %H:%M:%f', dc.dispatched_at), ''),
           coalesce(strftime('%Y-%m-%d %H:%M:%f', dc.completed_at), ''),
           coalesce(strftime('%Y-%m-%d %H:%M:%f', wd.updated_at), ''),
           coalesce(strftime('%Y-%m-%d %H:%M:%f', wp.updated_at), '')) AS change_ts
  FROM dispatch_contexts dc
  LEFT JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
  LEFT JOIN worker_dock_facts df ON df.dispatch_id = dc.id
  LEFT JOIN worker_presence wp ON wp.dispatch_id = dc.id
 WHERE 1 = 1
