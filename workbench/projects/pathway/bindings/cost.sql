-- Only what burns fuel has a price. The rest runs for free.
select year, generator, coalesce(per_mwh, 0) as value
from raw.technology
cross join (select distinct year from raw.fuel_price)
left join raw.fuel_price using (year, generator)
