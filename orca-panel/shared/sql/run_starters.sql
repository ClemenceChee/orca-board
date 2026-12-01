-- Worker handle -> the dispatch it belongs to, oldest first, so a later row wins. A run started from
-- inside a worker has that worker's terminal as its coordinator handle; this finds the worker. `at` is
-- created_at normalised, so a dispatch created after the run (a reused terminal) is not taken as its starter.
SELECT handle, dispatch_id, run_id, task_id, strftime('%Y-%m-%d %H:%M:%f', created_at) AS at FROM (
    SELECT wd.agent_terminal_handle AS handle, dc.id AS dispatch_id, dc.run_id, dc.task_id, dc.created_at
      FROM dispatch_contexts dc JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
     WHERE wd.agent_terminal_handle IS NOT NULL
    UNION
    SELECT dc.assignee_handle, dc.id, dc.run_id, dc.task_id, dc.created_at
      FROM dispatch_contexts dc
     WHERE dc.assignee_handle IS NOT NULL)
 ORDER BY at, dispatch_id
