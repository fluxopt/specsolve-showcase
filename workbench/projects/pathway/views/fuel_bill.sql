-- What each technology's fuel costs, from the output and the price it was solved with.
select scenario, year, generator, sum(p.value * weight.value * cost.value) as fuel_cost
from scenarios
join p using (run)
join source.weight as weight using (run, day)
join source.cost as cost using (run, year, generator)
group by all
having fuel_cost > 0
order by scenario, year
