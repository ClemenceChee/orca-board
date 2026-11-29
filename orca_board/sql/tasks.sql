-- Tasks with their change timestamp. The reader appends the run, ids and since filters and
-- ORDER_TASKS.
SELECT t.id, t.run_id, t.parent_id, t.task_title, t.display_name, t.status, t.deps, t.spec, t.result,
       t.created_at, t.completed_at,
       max(coalesce(strftime('%Y-%m-%d %H:%M:%f', t.created_at), ''),
           coalesce(strftime('%Y-%m-%d %H:%M:%f', t.completed_at), '')) AS change_ts
  FROM tasks t
 WHERE 1 = 1
