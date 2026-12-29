-- What each scenario costs over the four years, with every plant paid for in each year it stands, and what it emits.
with
standing as (
  select run, sum(capex.value) as cost
  from capex join solves using (run)
  where capex.year <= solves.year
  group by run
),
running as (select run, sum(value) as cost from opex group by run)
select
  scenario,
  any_value(standing.cost + running.cost) as cost,
  arg_min(emissions.value, year) as first_emissions,
  arg_max(emissions.value, year) as last_emissions,
  -arg_max(carbon.value, year) as last_carbon_price
from scenarios
join standing using (run)
join running using (run)
join emissions using (run)
join dual.carbon as carbon using (run, year)
group by scenario
order by cost
