-- Stats: task count per status. ?1: run id.
SELECT status, count(*) FROM tasks WHERE run_id = ? GROUP BY status
