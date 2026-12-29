-- The capacity standing in each year, one row per technology.
select scenario, year, generator, value as mw
from scenarios
join total using (run)
order by scenario, year
