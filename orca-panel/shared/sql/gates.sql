-- Decision gates with their change timestamp. The reader appends the run and since filters and
-- ORDER_GATES.
SELECT g.id, g.run_id, g.task_id, g.question, g.options, g.status, g.resolution, g.created_at,
       g.resolved_at,
       max(coalesce(strftime('%Y-%m-%d %H:%M:%f', g.created_at), ''),
           coalesce(strftime('%Y-%m-%d %H:%M:%f', g.resolved_at), '')) AS change_ts
  FROM decision_gates g
 WHERE 1 = 1
