import { useDashboard, useSolve, useStatus, type Filter } from './api'
import { Card } from './Card'
import { label } from './format'
import { Problems } from './parts'
import { choose, type Route } from './route'

export function Dashboard({ route }: { route: Route }) {
  const { data, error, isPlaceholderData } = useDashboard(route.name, route.chosen)
  if (error) return <Problems error={error} />
  if (!data) return <p className="muted">Reading the runs…</p>
  const pick = (filter: Filter, chosen: string[]) => {
    const next = new URLSearchParams(route.chosen)
    next.delete(filter.column)
    if (chosen.length < filter.options.length) for (const one of chosen) next.append(filter.column, one)
    choose(route, next)
  }
  return (
    <>
      <header className="intro">
        <h1>{data.title}</h1>
        <p>{data.description}</p>
      </header>
      <Stale shown={data.filters.find((filter) => filter.column === 'scenario')?.chosen.map(String)} />
      {data.filters.length > 0 && (
        <div className="filters">
          {data.filters.map((filter) => (
            <Pick key={filter.column} filter={filter} pick={(chosen) => pick(filter, chosen)} />
          ))}
        </div>
      )}
      <div className={isPlaceholderData ? 'tiles waiting' : 'tiles'}>
        {data.tiles.map((tile, at) => (
          <Card key={at} tile={tile} labels={data.labels} />
        ))}
      </div>
    </>
  )
}

/** One label out of a list, or any number of them. The last one left stays, because a chart of none says nothing. */
function Pick({ filter, pick }: { filter: Filter; pick: (chosen: string[]) => void }) {
  const chosen = filter.chosen.map(String)
  const toggled = (one: string) => (chosen.includes(one) ? chosen.filter((other) => other !== one) : [...chosen, one])
  return (
    <div className="filter" role="group" aria-label={filter.column}>
      <span className="muted">{filter.column}</span>
      {filter.options.map((option) => {
        const one = String(option)
        return (
          <button
            key={one}
            className="chip"
            aria-pressed={chosen.includes(one)}
            onClick={() => pick(filter.pick === 'one' ? [one] : toggled(one).length ? toggled(one) : [one])}
          >
            {label(option)}
          </button>
        )
      })}
    </div>
  )
}

/** The scenarios on this page whose files have changed since the run it draws. */
function Stale({ shown }: { shown?: string[] }) {
  const { data } = useStatus()
  const solve = useSolve()
  const stale = data?.filter((one) => one.state === 'changed' && (shown?.includes(one.scenario) ?? true)) ?? []
  if (stale.length === 0) return null
  const names = stale.map((one) => one.scenario)
  return (
    <div className="notice">
      <span>
        <strong>{names.join(', ')}</strong> changed since {names.length === 1 ? 'it was' : 'they were'} solved. This page draws the old run.
      </span>
      <button onClick={() => solve.mutate(names.map((scenario) => ({ scenario, levers: {} })))}>Solve again</button>
    </div>
  )
}
