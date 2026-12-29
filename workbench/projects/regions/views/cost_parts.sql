-- What the cost of a scenario is made of: running each technology, and the load that is not met.
select scenario, tech, value as cost
from scenarios
join spend using (run)
where cost > 0
union all
select scenario, 'load not met' as tech, sum(3000 * hours.value * shed.value) as cost
from scenarios
join shed using (run)
join source.hours as hours using (run, snapshot)
group by all
having cost > 0
order by scenario, tech
