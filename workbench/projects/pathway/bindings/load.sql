select year, day, hour, round(peak_mw * factor * share, 3) as value
from raw.load_shape
join raw.typical_day using (day)
cross join raw.demand_outlook
where outlook = $demand_outlook
