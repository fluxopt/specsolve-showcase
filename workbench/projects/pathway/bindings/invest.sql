select year, generator, per_mw_year * case generator when 'solar' then $solar_cost else 1 end as value
from raw.build_cost
