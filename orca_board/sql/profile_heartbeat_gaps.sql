-- Profiles: seconds between consecutive heartbeats of one sender in the runs of 'win'.
-- Follows profile_window.
SELECT CAST(round((julianday(created_at) - julianday(prev)) * 86400) AS INTEGER) FROM (
  SELECT created_at, lag(created_at) OVER (PARTITION BY run_id, from_handle ORDER BY sequence) AS prev
    FROM messages WHERE type = 'heartbeat' AND run_id IN (SELECT id FROM win))
 WHERE prev IS NOT NULL
