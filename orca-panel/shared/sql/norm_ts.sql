-- One stored timestamp, normalised like the cursor columns. ?1: the timestamp.
SELECT strftime('%Y-%m-%d %H:%M:%f', ?)
