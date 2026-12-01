-- Session workers (Orca's structured sessions), whose runs name them `orca_session_id:<id>`. Run only
-- when dispatch_contexts has assignee_orca_session_id (newer Orca); same columns and order as run_starters.
SELECT 'orca_session_id:' || dc.assignee_orca_session_id AS handle, dc.id AS dispatch_id, dc.run_id, dc.task_id,
       strftime('%Y-%m-%d %H:%M:%f', dc.created_at) AS at
  FROM dispatch_contexts dc
 WHERE dc.assignee_orca_session_id IS NOT NULL
 ORDER BY at, dc.id
