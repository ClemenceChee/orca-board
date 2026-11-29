-- Messages with their provenance. The reader appends the run and after-sequence filters,
-- then either ' ORDER BY m.sequence' or the last-N wrapper (see board_sql.messages).
SELECT m.id, m.run_id, m.sequence, m.type, m.priority, m.from_handle, m.to_handle, m.thread_id,
       m.subject, m.body, m.created_at, p.dispatch_id AS prov_dispatch_id, p.task_id AS prov_task_id
  FROM messages m
  LEFT JOIN message_dispatch_provenance p ON p.message_id = m.id
 WHERE 1 = 1
