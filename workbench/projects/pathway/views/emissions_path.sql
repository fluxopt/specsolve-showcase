-- What each year emits, and the price of one more tonne where a cap binds.
select scenario, year, emissions.value as emissions, -carbon.value as carbon_price
from scenarios
join emissions using (run)
join dual.carbon as carbon using (run, year)
order by scenario, year
