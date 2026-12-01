-- Profiles: the runs in 'win', oldest first. Follows profile_window.
SELECT r.id, r.created_at FROM runs r WHERE r.id IN (SELECT id FROM win)
 ORDER BY strftime('%Y-%m-%d %H:%M:%f', r.created_at)
