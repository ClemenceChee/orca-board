-- Stats: whole seconds from created_at to completed_at of each completed task. ?1: run id.
SELECT CAST(round((julianday(completed_at) - julianday(created_at)) * 86400) AS INTEGER)
  FROM tasks
 WHERE run_id = ? AND status = 'completed' AND completed_at IS NOT NULL
