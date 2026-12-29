-- The capacity standing in each year, one column per technology.
select
  scenario,
  year,
  sum(value) filter (generator = 'solar') as solar,
  sum(value) filter (generator = 'wind') as wind,
  sum(value) filter (generator = 'gas') as gas
from scenarios
join total using (run)
group by all
order by scenario, year
