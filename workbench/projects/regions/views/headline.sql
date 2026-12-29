-- What each scenario costs across the year, how much gas it burns, and the average price of a MWh over the hours and regions.
with
burnt as (select run, sum(p.value * hours.value) as mwh from p join source.hours as hours using (run, snapshot) where tech = 'gas' group by run),
priced as (select run, sum(balance.value) / sum(hours.value) as price from dual.balance as balance join source.hours as hours using (run, snapshot) group by run)
select scenario, any_value(objective) as cost, any_value(mwh) as gas_mwh, any_value(price) as average_price
from scenarios
join solves using (run)
join burnt using (run)
join priced using (run)
group by scenario
order by scenario
