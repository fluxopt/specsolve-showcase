-- What the cost of a scenario is made of: building each technology, paid for in every year it stands, and running it.
select scenario, generator || ' built' as part, sum(capex.value) as cost
from scenarios
join solves using (run)
join capex using (run)
where capex.year <= solves.year
group by all
union all
select scenario, generator || ' run' as part, sum(value) as cost
from scenarios
join opex using (run)
group by all
having cost > 0
order by scenario, part
