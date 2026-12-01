-- Worker terminal handle -> dispatch id (later rows win).
SELECT dispatch_id, agent_terminal_handle FROM worker_dispatches
 WHERE agent_terminal_handle IS NOT NULL ORDER BY updated_at
