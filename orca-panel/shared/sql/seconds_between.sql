-- Whole seconds from ?2 to ?1 (note the order: julianday(?1) - julianday(?2)).
SELECT CAST(round((julianday(?) - julianday(?)) * 86400) AS INTEGER)
