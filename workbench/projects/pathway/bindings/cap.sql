-- A year the policy does not cap gets a cap no fleet here could reach.
select year, coalesce(tonnes, 1e12) as value
from (select distinct year from raw.build_cost)
left join (from raw.co2_cap where policy = $co2_policy) using (year)
