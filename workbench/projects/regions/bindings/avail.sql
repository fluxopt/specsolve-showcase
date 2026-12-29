-- The sun by the hour and the season, and the wind in fronts of a few days that reach each region at its own time.
select
  ts as snapshot,
  bus,
  unnest(['solar', 'wind']) as tech,
  unnest([
    greatest(0, sin(pi() * (hour(ts) - 6) / 12)) * (0.55 - 0.3 * cos(2 * pi() * dayofyear(ts) / 365)),
    0.38 + 0.3 * sin(epoch(ts) / 86400 * 1.1 + wind_phase) + 0.08 * cos(epoch(ts) / 86400 * 7 + wind_phase)
  ]) as value
from range(timestamp '2030-01-01', timestamp '2031-01-01', to_hours($step)) as t(ts)
cross join raw.region
