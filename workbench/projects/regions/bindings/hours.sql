select ts as snapshot, $step::double as value from range(timestamp '2030-01-01', timestamp '2031-01-01', to_hours($step)) as t(ts)
