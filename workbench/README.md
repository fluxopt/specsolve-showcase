# workbench

Run a [specsolve](https://github.com/fluxopt/specsolve) model from a project
folder: SQL turns raw tables into the model's data, a scenario is a few lines of
YAML, every run is stored, and SQL queries all of them. A page in the browser
draws any part of the model, compares scenarios, and keeps a chart as a few lines
of a dashboard file in the same folder.

Each command below prints JSON with `--json`, so a script or an agent uses the
same ones as a person.

```bash
cd workbench && uv sync
cd projects/pathway

uv run workbench check                              # hold everything to the spec, solve nothing
uv run workbench run                                # every scenario
uv run workbench run base --set solar_cost=0.7      # one, with a lever moved
uv run workbench query headline                     # a view over the runs
uv run workbench compare base cheap_solar           # what two runs ask differently, and what comes of it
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

It is then at <http://localhost:8000>. The cases and everything the model is made
of are on the left. Tick two cases, and every chart compares them.

- **Boards** are the dashboards of the project, and the page starts on the first of
  them, the overview. It has the key figures of every case side by side. Then, for
  each case, it says which levers and patches make it differ from the first, and which
  quantities and prices that moves most. Each of these is a link to its chart.
  *Add to board* puts a chart of yours on a board.
- **Explore** draws any input, decision, result or price of the spec, without SQL
  and without a file. Each of its dimensions is a chip: show it across the chart,
  in colours or in panels, put it together into one number, or look at one label
  at a time. A line under the chart says what was done to the numbers. Beside it
  are the entry's maths, what it is made from, and for an input the binding that
  made it.
- **Review** puts what a change writes beside what it does: the files that differ
  from the last commit or from `main`, and for each scenario they touch, the
  results before and after. Two cases compare the same way.
- **More** has the *Model*, which is the spec as maths and as YAML with a scenario's
  patches in it, and *SQL*, a query over every run for what one entry cannot say.
  *Edit* on the Model page changes `model.yaml` itself.

A board is shaped where it stands. Drag a tile by its head and resize it by its
corner, or do both from the keyboard: on the grip of a tile, the arrow keys move it
and with Shift they resize it. A chart takes the size of its tile. *Add* puts a text
in Markdown, the key figures or the differences on the board. The menu of a tile
doubles, describes or removes it, and sets the ends of its axis, its unit, and whether
the largest comes first. *Undo* takes back every step, and nothing is in the file until
it is saved. A phone has the tiles under each other, in the order of the file.

The same menu gives the numbers of a tile as CSV, with every digit they have, and the
tile as a PNG for a slide. The menu of the board prints all of it on one sheet, which
the browser also saves as a PDF.

*Try levers* solves a scenario with its levers moved. The answer joins the cases,
and can be kept as a scenario file. The address of the page has all that is on
screen, so a link shows somebody else the same view.

A year of hours is drawn in steps that fit the screen, such as the average of each
day, and the chart says which. Drag over a part of it to look closer, and the steps
get finer. As a *Duration curve* it is every hour from the highest to the lowest, and
the pointer says for how many hours a price is at least so high. *Hour by day* has the
hours of a day down and the days across, so a noon in summer and an evening in winter are
each in one corner. A line over the *Hour of the day* is the average day.

Regions with [places](#places) go on a *Map*. A circle is as large as its number, and has
the technologies as slices. Prices do not add up, so they have a shade and all one size.
The borders come with the page, so a map asks no other server for anything.

What breaks stays small. A tile that cannot be drawn says so in its own place, and
the others stay. While the server is away the page says that too, keeps what is on
screen, and reads everything again once the server is back.

The page writes `dashboards/<name>.yaml`, `model.yaml` and new files under
`scenarios/`, and nothing else in the project. They are the files a person would
write: a dashboard keeps its comments, and its difference to the last commit is
the change that was made. If somebody else has changed the file in the meantime,
the page does not write over it. Data, bindings and patches are edited as files.

The model is edited in [mathspec-editor](https://github.com/fluxopt/mathspec-editor),
which colours, completes and explains what the file declares. A text that mathspec
refuses is not written. It stays in the editor, with the refusal on its line. The
editor follows a later mathspec than the one that solves here. A model that has
`relations:` is therefore marked there, and is saved all the same: mathspec itself
has the last word, and not the marks. The version of the editor is a commit in
[`page/package.json`](page/package.json).

An edited file shows at once. What the server has drawn it remembers for as long
as the project's files and the runs are as they were, so a second visit to a board
is answered at once. A restart loses nothing but the queue of solves. A solve is a
`workbench run` in a process of its own, one at a time. To work on the page itself,
run `npm run dev` in `page/` beside the server.

There are no users and no passwords. `serve` answers this machine alone unless
`--host` says otherwise, and then everyone who can reach it can solve, query, and
save dashboards, scenarios and the model.

## The project folder

[`projects/pathway`](projects/pathway) is the planner this repository already
solves, as a folder. [`projects/regions`](projects/regions) is another model for the
same tool, at real size: a year of 8,760 hours in ten regions with batteries.

```text
project.yaml       the levers, the sweep, the solver, the weights and units, the key figures and colours
model.yaml         the spec, in mathspec's language
data/              raw tables, csv or parquet
bindings/          one query per name the spec declares
places/            where the labels of a dimension are, for a map
scenarios/         levers and patches, by name
patches/           changes to the spec
views/             queries over the runs
dashboards/        entries of the spec, and views, as tables and charts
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

### Places

A query under `places/` says where the labels of a dimension are, in degrees.
`places/bus.sql` is all that a map of regions needs:

```sql
select bus, lon, lat from raw.region
```

No solve reads it, so a place that is corrected leaves every run as it is. `check` refuses
a label that is in two places, and a number that is no longitude or latitude, such as the
metres of a projected grid. A label that has no place is named under the map, and is in
its table. The borders are those of [Natural Earth](https://www.naturalearthdata.com),
which draws them as they are held rather than as they are claimed.

### Dashboards

A tile shows an entry of the spec, or a view:

```yaml
# dashboards/pathway.yaml, in part
title: Pathway
filters: {scenario: many}
tiles:
  - {title: Emissions, show: emissions, mark: line, x: year, color: scenario, unit: tonnes a year}
  - {title: Cost over the pathway, view: headline, mark: bar, x: cost, y: scenario}
```

- `show` takes a name as a query does: `p`, `emissions`, `dual.balance`. Its
  number is what is drawn, so a tile does not name it. Every dimension it has is
  on a channel, held by `at: {day: winter}`, or put together by `over: {hour: sum}`,
  which may also be `mean`, `max` or `min`. One that is nowhere is refused, by name.
- `range: {snapshot: [2030-06-01, 2030-06-30]}` keeps a stretch of a scale, both ends
  and all of the last day included. `every: {snapshot: day}` draws a scale in steps,
  or `every: {hour: 6}` where its labels are numbers. A step is the average of what is
  in it, unless `over` says otherwise.
- A channel may name a part of a time: `x: snapshot.hour` is the average day, and there
  are `snapshot.weekday` and `snapshot.month`. With `mark: cells`, `x: snapshot`,
  `every: {snapshot: day}` and `y: snapshot.hour`, each hour of each day is a cell.
- `duration: [snapshot]` in place of `x` makes a `line` a duration curve. It sorts every
  number of the dimensions it lists from the highest, over how long each lasts.
  `duration: [hour, day]` sorts the hours of typical days into a year.
- `view` is a query under `views/`, for what one entry cannot say. The tile names
  the columns to draw.
- `summary` is a tile the page lays out on its own: `figures`, the key figures of each
  scenario, or `differences`, what makes each of them differ from the first.
- `text` is a tile of its own words, in Markdown, with maths as `` $`x^2`$ ``. It needs
  no title.
- `place: {left: 6, width: 4, height: 12}` puts a tile of any kind on a board of 12
  columns. Each part may be left out. The tile then stands beside the one before it
  where there is room, half as wide as the board or all of it for a table or a facet,
  and as high as its content. A row is 20 pixels. Each tile goes up as far as the ones
  before it in the file let it. So a tile that is moved is a few lines that are moved,
  and one that is resized is one line that is changed.
- `mark` is `table`, `bar`, `grouped`, `line`, `area`, `cells` or `map`. `bar` stacks
  what `color` tells apart, and `grouped` puts it side by side.
- `mark: map` has a circle at the place of each `x`, and `color` cuts it into slices. A pie
  of what does not add up is refused, such as one of scenarios, prices or peaks. Give each
  a map of its own with `facet`.
- `axis: [0, 40000]` sets where the axis of the number starts and ends, or the colours of
  `cells`, and `axis: [null, 40000]` one end alone. The page says how many numbers are
  beyond it. Bars and areas start at 0, so an axis that cuts them off there is refused.
- `order: size` puts the names of bars and cells from the largest to the smallest.
- `color` tells series apart, and `facet` repeats the chart per label. In
  `cells`, `color` is the number.
- A filter narrows every tile that has its column, to `one` label or to `many`.
- Rows that no column tells apart are refused, because five scenarios stacked
  into one bar look like one that costs five times as much.
- A label keeps its colour whatever a filter hides. A dimension's labels come in
  the order of its binding, and `colors` in `project.yaml` gives a label a colour
  of its own: `colors: {generator: {wind: blue}}`.

A project has a dashboard `overview` before anybody writes one, with both summaries on
it. Change it in the page, or write `dashboards/overview.yaml`, and it is yours.

`figures: headline` in `project.yaml` names the view with the key figures, one row
per scenario. The page puts them beside each case. Without it, the figure is the
objective. `reference: base` names the scenario that the others are held against. It
comes first everywhere, and without it the first by name does.

`check` finds a dashboard that names an entry, a view or a column there is none of. What a
chart looks like is the page's affair, so another front end can draw the same
files from the same server. Its endpoints are listed at `/docs`.

### What is put together, and how

A total is only as good as what it counts. Two entries of `project.yaml` say what the
spec does not:

```yaml
weights: {day: weight}             # a typical day stands for as many days as the parameter 'weight' says
units: {hour: h, p: MW, weight: 1} # what a quantity is in, and what one label of a scale counts
```

- **Weights.** A sum or an average over `day` counts each day by its weight. An
  expression that has the weight in its own maths is not counted by it again. A price
  is divided by the weight, to be the price of one hour and not of 120.
- **Order.** What is added up comes first, then averages, then the highest and the
  lowest. So the peak of a region's output is the peak of its plants together, and not
  the sum of peaks at different hours.
- **Duration.** A curve is sorted after everything else is put together. A label lasts
  as long as its weight, so 24 hours of three typical days come to 8,760. The page gets
  the points that a chart can tell apart, at most 800 a curve, and each of them is exact.
- **Units.** Added up over hours, MW become MWh, and EUR/h become EUR. Regions beside
  each other add up to more MW. Where `units` says too little, the number has no unit,
  and a line says what is missing. Nothing is converted.
- **Gaps.** A row that a parameter's data leaves to `missing:` counts as the model
  counts it. A decision that does not exist somewhere is no zero: an average leaves it
  out, and says so.
- **What is usual.** The page reads from the maths what makes sense to add up. It
  averages a price, a rate or a ratio, and the content of a battery over time. Another
  choice is drawn as well, with a line that says why it is doubtful. Where the maths
  says nothing, nothing is put together until you choose.
- **Never.** Scenarios are alternatives, and are not added up.

### What makes the difference

The overview, the review and `workbench compare` name what moves between two scenarios,
and rank it.

- Each entry is put together as above, and the years of a sweep are averaged. So the
  number is the one its own chart has.
- An entry is named at one label, such as `opex` of gas, where that label has nine tenths
  of the change, or where changes cancel out. Otherwise it is named whole. A typical day
  has a weight, so an entry is never named at one.
- What moves most comes first. How far something moves is measured against the largest
  entry in the same unit, so a trifle that doubles does not come before a large one that
  gains a tenth. An entry without a unit in `project.yaml` is measured against itself.
- A price of zero that becomes one is named too, and so is a constraint that only one of
  the two has.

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
- 105 mistakes in a project folder are each named by their file, before a solve;
- what a tile puts together is what a plain loop over the archive's rows makes of it,
  for 240 tiles drawn at random over six kinds of entry, and for 100 duration curves;
- what moves between two scenarios is the number that its own chart draws;
- the same question is one run, and another question is another;
- a query cannot write, read outside `runs/`, or reach the network;
- the server remembers no answer beyond a change of the files or the runs behind it;
- requests at the same time do not read each other's answers, a cancelled solve
  leaves nothing behind, and a query that takes too long is stopped.

`npm run test`, in `page/`, drives the built page in a browser, over a copy of each
project:

- the page opens on what each case costs and why, and each number there opens as its chart;
- levers are tried, compared and kept as a scenario; a chart goes on a new board,
  and the review shows the file; a changed scenario is beside what it was;
- wherever a dimension is moved, every dimension is in one place, and the server
  draws a sample of 120 of the charts that this leads to;
- a change of the model is saved as it was typed, and what mathspec refuses is marked on
  its line and not written;
- a board is dragged, resized and written on, by pointer and by keyboard, and its file
  puts every tile where it was dropped, on 3,000 boards drawn at random; every step is
  taken back; every tile of every board is as high as its content on three screens;
- a year of hours opens in steps, a drag looks closer, and what is on screen goes on a
  board; what the pointer says of a duration curve, and of an hour of a day, is true of
  the prices behind it;
- a circle on a map is as large as its number and stands where its place is, anywhere on the
  globe, and the page asks no other server for the borders;
- a broken answer takes its own tile alone, and the page gets over a server that is away;
- no page logs an error, or is wider than a phone.

## Not here yet

Drafts of a change beside the project and agents that write them, users, and an
index for thousands of runs. Two processes
that solve at once are safe for different questions, and the last one to finish
wins where they ask the same.
