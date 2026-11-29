-- Assignee handle -> dispatch id (later rows win).
SELECT id, assignee_handle FROM dispatch_contexts
 WHERE assignee_handle IS NOT NULL ORDER BY created_at
