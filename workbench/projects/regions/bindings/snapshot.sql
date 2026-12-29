select ts as snapshot from range(timestamp '2030-01-01', timestamp '2031-01-01', to_hours($step)) as t(ts) order by ts
