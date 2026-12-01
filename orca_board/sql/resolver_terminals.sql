-- Worker terminal handle -> dispatch id and its run (later rows win).
SELECT wd.dispatch_id, wd.agent_terminal_handle, dc.run_id FROM worker_dispatches wd
  LEFT JOIN dispatch_contexts dc ON dc.id = wd.dispatch_id
 WHERE wd.agent_terminal_handle IS NOT NULL ORDER BY wd.updated_at
