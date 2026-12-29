-- What one more MWh would cost in every hour. The dual counts every day a typical day stands for, so it is divided by them.
select scenario, year, day, hour, balance.value / weight.value as price
from scenarios
join dual.balance as balance using (run)
join source.weight as weight using (run, day)
order by scenario, year, day, hour
