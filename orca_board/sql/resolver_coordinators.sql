-- Coordinator terminal handle -> the runs it coordinates.
SELECT run_id, terminal_handle FROM run_coordinator_handles
 WHERE terminal_handle IS NOT NULL
 UNION SELECT id, coordinator_handle FROM runs
 WHERE coordinator_handle IS NOT NULL
