-- What each technology produces in every hour.
select scenario, year, day, hour, generator, value as mw
from scenarios
join p using (run)
order by scenario, year, day, hour
