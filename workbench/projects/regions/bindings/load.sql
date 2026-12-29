-- Higher in winter and in the evening, lower at the weekend.
select
  ts as snapshot,
  bus,
  scale * (260 + 60 * cos(2 * pi() * dayofyear(ts) / 365) + 55 * sin(pi() * (hour(ts) - 9) / 12) - if(isodow(ts) > 5, 40, 0)) as value
from range(timestamp '2030-01-01', timestamp '2031-01-01', to_hours($step)) as t(ts)
cross join raw.region
