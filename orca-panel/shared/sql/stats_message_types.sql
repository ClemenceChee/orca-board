-- Stats: message count per type. ?1: run id.
SELECT type, count(*) FROM messages WHERE run_id = ? GROUP BY type
