# workbench

Run a [specsolve](https://github.com/fluxopt/specsolve) model from a project
folder: SQL turns raw tables into the model's data, a scenario is a few lines of
YAML, every run is stored, and SQL queries all of them. A dashboard is a file in
the same folder, and a page in the browser draws it.

Each command below prints JSON with `--json`, so a script or an agent uses the
same ones as a person.

```bash
cd workbench && uv sync
cd projects/pathway

uv run workbench check                              # hold everything to the spec, solve nothing
uv run workbench run                                # every scenario
uv run workbench run base --set solar_cost=0.7      # one, with a lever moved
uv run workbench query headline                     # a view over the runs
uv run workbench compare base cheap_solar           # what differs between two runs
uv run workbench status                             # which scenarios a changed file has outdated
```

`headline` prints one row per scenario:

```text
| scenario    | cost         | first_emissions | last_emissions | last_carbon_price |
|-------------|--------------|-----------------|----------------|-------------------|
| cheap_solar | 82747877.32  | 35304.66        | 22450.31       | 0.00              |
| base        | 87618565.43  | 37461.49        | 21416.66       | 0.00              |
| no_new_gas  | 87998207.63  | 37461.49        | 17897.62       | 0.00              |
| carbon_cap  | 88737774.89  | 37461.49        | 10000.00       | 217.27            |
| high_demand | 105128694.78 | 37461.49        | 28109.66       | 0.00              |
```

`cost` counts a plant in every year it stands. The model's own `capex` counts it
only in the year it is built, so a sum of the four objectives is no cost of the
pathway: by that sum, forbidding new gas would look cheaper than `base`.

## The page

Build it once, with Node 22 or later, and serve the project folder:

```bash
npm --prefix workbench/page ci
npm --prefix workbench/page run build
uv run --project workbench workbench serve --project workbench/projects/pathway
```

It is then at <http://localhost:8000>, and has:

- **Scenarios**: each file under `scenarios/`, whether its run is still current,
  and a form that solves one with its levers moved;
- **the dashboards** of the project;
- **Compare**: two runs, by their levers, their spec, the rows of data that differ and their objectives;
- **Model**: the spec as math and as YAML, and each input with the query behind it;
- **SQL**: a query over every run, as a table or a chart, with the two files that would keep it on a dashboard.

The server holds nothing but the queue of solves. It reads the project folder on
every request, so an edited file shows at once, and it never writes to it. A
solve is a `workbench run` in a process of its own, one at a time. To work on the
page itself, run `npm run dev` in `page/` beside the server.

There are no users and no passwords. `serve` answers this machine alone unless
`--host` says otherwise, and then everyone who can reach it can solve and query.

## The project folder

[`projects/pathway`](projects/pathway) is the planner this repository already
solves, as a folder:

```text
project.yaml       the levers, the sweep and the solver
model.yaml         the spec, in mathspec's language
data/              raw tables, csv or parquet
bindings/          one query per name the spec declares
scenarios/         levers and patches, by name
patches/           changes to the spec
views/             queries over the runs
dashboards/        views as tables and charts
runs/              what was solved, outside git
```

### Bindings

A binding turns raw tables into one input of the model.
`bindings/load.sql` is the whole of `load`:

```sql
select year, day, hour, round(peak_mw * factor * share, 3) as value
from raw.load_shape
join raw.typical_day using (day)
cross join raw.demand_outlook
where outlook = $demand_outlook
```

- `raw.<table>` is a file under `data/`, and `$demand_outlook` is a lever.
- A parameter's query returns the dimensions the spec declares and `value`. In a
  sweep by label it may also return the sweep's column, here `year`.
- A dimension's query returns its labels, and needs an `order by`: the order of
  the rows is the order of the labels.
- A parameter's rows may come in any order. A missing row, a repeated one and a
  label the spec does not know are each refused, by name.

SQL reads `data/` and nothing else. Where SQL gets awkward, a binding is a polars
function instead, such as [`avail.py`](projects/pathway/bindings/avail.py). Python
can do anything a program can, so run only functions you have read.

### Scenarios

A scenario sets levers, lays patches over the spec, or both:

```yaml
# scenarios/cheap_solar.yaml
description: solar builds at 60% of the reference cost
levers: {solar_cost: 0.6}
```

```yaml
# scenarios/no_new_gas.yaml
description: gas that stands today may run, and none is added
patches: [no_new_gas]
```

A lever may list its `choices` in `project.yaml`. A scenario that sets another
value is refused, and the page offers them as a list.

### Dashboards

A dashboard names views, and which of their columns to draw:

```yaml
# dashboards/dispatch.yaml, in part
title: Dispatch
filters: {scenario: one, year: one}
tiles:
  - {title: Output, view: dispatch, mark: area, x: hour, y: mw, color: generator, facet: day, unit: MW}
```

- `mark` is `table`, `bar`, `line`, `area` or `cells`.
- `color` tells series apart, and `facet` repeats the chart per label. In
  `cells`, `color` is the number.
- A filter narrows every tile that has its column, to `one` label or to `many`.
- Rows that no column tells apart are refused, because five scenarios stacked
  into one bar look like one that costs five times as much.
- A label keeps its colour whatever a filter hides. A dimension's labels come in
  the order of its binding.

`check` finds a dashboard that names a view or a column there is none of. What a
chart looks like is the page's affair, so another front end can draw the same
files from the same server. Its endpoints are listed at `/docs`.

### Where a calculation goes

| The calculation | Where |
|---|---|
| is part of the optimisation, or several charts need it | a named expression in `model.yaml` |
| joins, converts a unit, resamples, picks the top ten | a binding or a view |
| downloads or cleans a source | a script of your own that writes to `data/` |

## Runs

A run is named by its question: the spec, every row of data, the sweep and the
solver. Asking the same question again reads the run back, whichever scenario
asked it. `base --set solar_cost=0.6` is the run of `cheap_solar`.

```text
runs/a4627bad9471/         the archive, as specsolve writes it
runs/a4627bad9471.json     a digest of each input, the bindings' text, how it ended, who asked and at which commit
```

An infeasible scenario is a run too. It keeps the constraints and bounds that
exclude each other, and `workbench run` prints them.

## Queries

Each table has a `run` column to join on.

| Table | One row per |
|---|---|
| `scenarios` | scenario, for the run that answered it last: `run`, `status`, `levers`, `commit`, `asked_at` |
| `solves` | solve, so one per period here: `termination_condition`, `objective`, `solved_at` |
| `primal.<variable>`, `dual.<constraint>`, `expression.<name>` | coordinate, with `value` |
| `source.<name>` | row of an input, as it was solved |
| a view, by its file's name | whatever it selects |

`total` alone finds `primal.total`; a dual needs its schema. A query is one
`SELECT`. It reads `runs/`, writes nothing, and has no network.

`check` holds each view to the spec as well, over empty tables, so a view that
names a column the model no longer has is found before anything is solved.

## What the tests hold

`uv run pytest`, in this folder:

- the bindings return the rows the solve job in [`../src`](../src/showcase/scenarios.py)
  builds in Python, for its four scenarios, and the spec is the same;
- 35 mistakes in a project folder are each named by their file, before a solve;
- the same question is one run, and another question is another;
- a query cannot write, read outside `runs/`, or reach the network;
- requests at the same time do not read each other's answers, a cancelled solve
  leaves nothing behind, and a query that takes too long is stopped.

`npm run test`, in `page/`, drives the built page in a browser: a lever is moved,
solved, compared and drawn, and no page logs an error.

## Not here yet

Editing from the page, users, and an index for thousands of runs. Two processes
that solve at once are safe for different questions, and the last one to finish
wins where they ask the same.
