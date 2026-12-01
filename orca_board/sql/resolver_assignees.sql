-- Assignee handle -> dispatch id and its run (later rows win).
SELECT id, assignee_handle, run_id FROM dispatch_contexts
 WHERE assignee_handle IS NOT NULL ORDER BY created_at
