-- What each scenario costs over the pathway, and what it still emits at the end.
select
  scenario,
  sum(objective) as cost,
  arg_min(emissions.value, year) as first_emissions,
  arg_max(emissions.value, year) as last_emissions,
  -arg_max(carbon.value, year) as last_carbon_price
from scenarios
join solves using (run)
join emissions using (run, year)
join dual.carbon as carbon using (run, year)
group by scenario
order by cost
