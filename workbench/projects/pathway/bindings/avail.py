import polars as pl


def avail(raw, levers):
    """One row per hour and technology, from a table with a column per weather-driven technology.

    A technology without a column does not depend on the weather, so it is always available.
    """
    technology = raw['technology'].select('generator')
    hours = raw['capacity_factor'].select('day', 'hour')
    given = raw['capacity_factor'].unpivot(index=['day', 'hour'], variable_name='generator', value_name='value')
    return (
        hours.join(technology, how='cross')
        .join(given, on=['day', 'hour', 'generator'], how='left')
        .with_columns(pl.col('value').fill_null(1.0))
    )
