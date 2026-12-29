import { lazy, Suspense } from 'react'

import { useInput, useModel, useProject, type Model as Found } from './api'
import { DataTable } from './DataTable'
import { Problems, Tabs } from './parts'
import { choose, type Route } from './route'

/** KaTeX loads with the first model that is shown, so the other pages do without it. */
const Math = lazy(() => import('./Math'))
const VIEWS = ['math', 'yaml', 'data'] as const

export function Model({ route }: { route: Route }) {
  const { data: project } = useProject()
  const names = Object.keys(project?.scenarios ?? {})
  const scenario = route.chosen.get('scenario') || (names.includes('base') ? 'base' : (names[0] ?? ''))
  const as = VIEWS.find((one) => one === route.chosen.get('as')) ?? 'math'
  const input = route.chosen.get('input') ?? ''
  const { data, error } = useModel(scenario)
  const go = (chosen: Record<string, string>) => choose(route, { scenario, as, ...(input && { input }), ...chosen })
  return (
    <>
      <header className="intro">
        <h1>Model</h1>
        <p>The spec as {scenario || 'a scenario'} solves it, with its patches laid over it, and the data it is given.</p>
      </header>
      <div className="filters">
        <select aria-label="Scenario" value={scenario} onChange={(event) => go({ scenario: event.target.value })}>
          {names.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <Tabs of={VIEWS} on={as} pick={(one) => go({ as: one })} name="Show the model as" />
      </div>
      {error && <Problems error={error} />}
      {data && !error && as === 'math' && (
        <section className="card">
          <Suspense fallback={<p className="muted">Typesetting…</p>}>
            <Math markdown={data.markdown} />
          </Suspense>
        </section>
      )}
      {data && !error && as === 'yaml' && (
        <section className="card">
          <pre>{data.yaml}</pre>
        </section>
      )}
      {data && !error && as === 'data' && <Data scenario={scenario} inputs={data.inputs} on={input || data.inputs[0]?.name || ''} pick={(one) => go({ input: one })} />}
    </>
  )
}

/** Each name the spec declares, the query that binds it, and the rows that query returns. */
function Data({ scenario, inputs, on, pick }: { scenario: string; inputs: Found['inputs']; on: string; pick: (name: string) => void }) {
  const { data, error } = useInput(scenario, on)
  const input = inputs.find((one) => one.name === on)
  return (
    <div className="split">
      <nav className="card names" aria-label="Inputs">
        {inputs.map((one) => (
          <button key={one.name} aria-pressed={one.name === on} onClick={() => pick(one.name)}>
            <code>{one.name}</code>
            <span className="muted small">{one.description}</span>
          </button>
        ))}
      </nav>
      <section className="card">
        <header>
          <h2>{on}</h2>
        </header>
        {input?.text ? (
          <>
            <code className="muted small">{input.file}</code>
            <pre>{input.text}</pre>
          </>
        ) : (
          <p className="muted">No binding.</p>
        )}
        {error && <Problems error={error} />}
        {data && (
          <>
            <h3>{data.height} rows</h3>
            <DataTable table={data} caption={on} />
          </>
        )}
      </section>
    </div>
  )
}
