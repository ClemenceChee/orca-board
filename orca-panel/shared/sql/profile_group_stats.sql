-- Profiles: counts, nearest-rank median and P95 per group of 'd'. {key} is replaced by
-- 'agent' or 'pattern'. Follows profile_dispatch_rows.
, ranked AS (
  SELECT {key} AS k, dur, row_number() OVER (PARTITION BY {key} ORDER BY dur) AS rk,
         count(*) OVER (PARTITION BY {key}) AS n
    FROM d WHERE dur IS NOT NULL AND dur >= 0 AND {key} IS NOT NULL
), pct AS (
  SELECT k, max(n) AS samples,
         max(CASE WHEN rk = (n + 1) / 2 THEN dur END) AS median_s,
         max(CASE WHEN rk = (95 * n + 99) / 100 THEN dur END) AS p95_s
    FROM ranked GROUP BY k
)
SELECT g.k, g.dispatches, g.finished, g.failed, g.title, pct.samples, pct.median_s, pct.p95_s
  FROM (SELECT {key} AS k, count(*) AS dispatches, sum(finished) AS finished, sum(failed) AS failed,
               min(title) AS title
          FROM d WHERE {key} IS NOT NULL GROUP BY {key}) g
  LEFT JOIN pct ON pct.k = g.k
