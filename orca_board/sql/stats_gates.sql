-- Stats: each gate's status and whole seconds from created to resolved. ?1: run id.
SELECT status, CAST(round((julianday(resolved_at) - julianday(created_at)) * 86400) AS INTEGER) AS dur
  FROM decision_gates WHERE run_id = ?
