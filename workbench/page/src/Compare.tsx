import { useCompare, useProject, useRuns, type Comparison, type Row, type Table } from './api'
import { DataTable } from './DataTable'
import { quantity } from './format'
import { Problems } from './parts'
import { choose, type Route } from './route'

export function Compare({ route }: { route: Route }) {
  const { data: runs } = useRuns()
  const { data: project } = useProject()
  const asked = new Set(runs?.flatMap((run) => Object.keys(run.asked)))
  const files = Object.keys(project?.scenarios ?? {})
  const names = [...files.filter((name) => asked.has(name)), ...[...asked].filter((name) => !files.includes(name)).sort()]
  const one = route.chosen.get('one') || names[0] || ''
  const other = route.chosen.get('other') || names.find((name) => name !== one) || ''
  const { data, error } = useCompare(one, other)
  const pick = (side: 'one' | 'other') => (
    <select aria-label={side === 'one' ? 'From' : 'To'} value={side === 'one' ? one : other} onChange={(event) => choose(route, { one, other, [side]: event.target.value })}>
      {names.map((name) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  )
  return (
    <>
      <header className="intro">
        <h1>Compare</h1>
        <p>What was asked differently, and what came out.</p>
      </header>
      <div className="filters">
        {pick('one')} <span className="muted">with</span> {pick('other')}
      </div>
      {error && <Problems error={error} />}
      {names.length < 2 && runs && <p className="muted">Solve two scenarios first.</p>}
      {data && !error && <Found data={data} one={one} other={other} />}
    </>
  )
}

function Found({ data, one, other }: { data: Comparison; one: string; other: string }) {
  const levers = Object.entries(data.levers)
  const sources = Object.entries(data.sources)
  const same = data.runs[0] === data.runs[1]
  const ended = ['termination_condition', 'termination_condition_other']
  const solved = data.objective.rows.every((row) => ended.every((column) => row[column] === 'optimal'))
  return (
    <>
      <section className="card">
        <header>
          <h2>Objective</h2>
        </header>
        <Total table={data.objective} one={one} other={other} />
        <DataTable table={sideBySide(solved ? without(data.objective, ended) : data.objective, solved ? ['objective'] : ['objective', 'termination_condition'], one, other)} caption="Objective per solve" />
      </section>
      <section className="card">
        <header>
          <h2>What was asked</h2>
        </header>
        {same && <p>Both are the same question, so they are one run.</p>}
        {levers.length > 0 && (
          <table className="narrow">
            <thead>
              <tr>
                <th>lever</th>
                <th>{one}</th>
                <th>{other}</th>
              </tr>
            </thead>
            <tbody>
              {levers.map(([name, [from, to]]) => (
                <tr key={name}>
                  <td>
                    <code>{name}</code>
                  </td>
                  <td>{String(from)}</td>
                  <td>{String(to)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data.spec.length > 0 && (
          <>
            <h3>The spec</h3>
            <pre className="diff">
              {data.spec.map((line, at) => (
                <div key={at} className={at < 2 ? 'muted' : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : undefined}>
                  {line || ' '}
                </div>
              ))}
            </pre>
          </>
        )}
        {sources.map(([name, rows]) => (
          <details key={name}>
            <summary>
              <code>{name}</code>: {rows === null ? 'only one of them has it' : `${rows.height} ${rows.height === 1 ? 'row differs' : 'rows differ'}`}
            </summary>
            {rows && <DataTable table={sideBySide(rows, ['value'], one, other)} caption={name} />}
          </details>
        ))}
      </section>
    </>
  )
}

const without = (table: Table, left: string[]): Table => ({
  ...table,
  columns: Object.fromEntries(Object.entries(table.columns).filter(([name]) => !left.includes(name))),
})

/** *table* with each of *values* and its `_other` twin next to each other, headed by who they belong to. */
function sideBySide(table: Table, values: string[], one: string, other: string): Table {
  const heading = (value: string, who: string) => (values.length === 1 ? who : `${value === 'termination_condition' ? 'ended' : value}, ${who}`)
  const names = new Map(values.filter((value) => `${value}_other` in table.columns).flatMap((value) => [[value, heading(value, one)], [`${value}_other`, heading(value, other)]] as const))
  const columns = [...Object.keys(table.columns).filter((name) => !names.has(name)), ...names.keys()]
  const renamed = (row: Row) => Object.fromEntries(columns.map((name) => [names.get(name) ?? name, row[name] ?? null]))
  return { columns: Object.fromEntries(columns.map((name) => [names.get(name) ?? name, table.columns[name]!])), rows: table.rows.map(renamed) }
}

function Total({ table, one, other }: { table: Table; one: string; other: string }) {
  const sum = (column: string) => table.rows.reduce((total, row) => total + (typeof row[column] === 'number' ? row[column] : Number.NaN), 0)
  const [from, to] = [sum('objective'), sum('objective_other')]
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  const share = from === 0 ? '' : ` (${((to / from - 1) * 100).toFixed(1)}%)`
  return (
    <p className="headline">
      {to === from
        ? 'Both have the same objective'
        : `${other} is ${quantity(Math.abs(Math.round(to - from)))} ${to < from ? 'lower' : 'higher'} than ${one}${share}`}
      {table.rows.length > 1 && <span className="muted small"> summed over {table.rows.length} solves</span>}
    </p>
  )
}
