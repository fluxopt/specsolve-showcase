import { useState } from 'react'

import { useModel, useProject, useSelect, type Mark, type Table, type Tile } from './api'
import { TileChart } from './chart'
import { DataTable } from './DataTable'
import { Problems, Snippet } from './parts'

const FIRST = 'select * from scenarios'
const MARKS: Record<Mark, ('x' | 'y' | 'color' | 'facet')[]> = {
  table: [],
  bar: ['x', 'y', 'color', 'facet'],
  line: ['x', 'y', 'color', 'facet'],
  area: ['x', 'y', 'color', 'facet'],
  cells: ['x', 'y', 'color', 'facet'],
}
const NONE: Tile = { title: 'Your chart', view: 'your_view', mark: 'table', x: null, y: null, color: null, facet: null, unit: '', description: '' }

/** What was typed outlives a visit to another page. */
let kept = { sql: FIRST, tile: NONE }

/** A query over the runs, and the chart it could be, down to the two files that make it a dashboard's. */
export function Sql() {
  const { data: project } = useProject()
  const { data: model } = useModel(Object.keys(project?.scenarios ?? {})[0] ?? '')
  const [sql, setSql] = useState(kept.sql)
  const [tile, setTile] = useState(kept.tile)
  const select = useSelect()
  const run = (next: { sql?: string; tile?: Tile }) => {
    kept = { sql: next.sql ?? sql, tile: next.tile ?? tile }
    setSql(kept.sql)
    setTile(kept.tile)
    select.mutate({ sql: kept.sql, tile: named(kept.tile) ? kept.tile : null })
  }
  const { data, error } = select
  return (
    <>
      <header className="intro">
        <h1>SQL</h1>
        <p>One select over every run, in DuckDB's SQL, or the name of a view. It can change nothing.</p>
      </header>
      <section className="card">
        <textarea
          aria-label="Query"
          spellCheck={false}
          rows={Math.max(4, sql.split('\n').length + 1)}
          value={sql}
          onChange={(event) => setSql(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) run({})
          }}
        />
        <div className="row">
          <button className="primary" onClick={() => run({})} disabled={select.isPending}>
            {select.isPending ? 'Running…' : 'Run'}
          </button>
          <span className="muted small">or Ctrl+Enter</span>
        </div>
        <details open>
          <summary>Tables</summary>
          <dl className="names-of">
            <dt>views</dt>
            <dd>
              {project?.views.map((name) => (
                <button key={name} className="tag" onClick={() => run({ sql: name })}>
                  {name}
                </button>
              ))}
            </dd>
            <dt>runs</dt>
            <dd>
              <code className="tag">scenarios</code>
              <code className="tag">solves</code>
            </dd>
            {Object.entries(model?.tables ?? {}).map(([schema, names]) => (
              <Names key={schema} schema={schema} names={names} pick={(name) => run({ sql: `from ${name}` })} />
            ))}
          </dl>
        </details>
      </section>
      {error && <Problems error={error} />}
      {data && !error && (
        <section className="card">
          <Build table={data} tile={tile} set={(next) => run({ tile: next })} />
          {data.problem ? (
            <Problems error={data.problem} />
          ) : named(tile) ? (
            <TileChart tile={tile} table={data} labels={data.labels} />
          ) : (
            <DataTable table={data} caption="Rows" />
          )}
          {data.more && !data.problem && <p className="muted small">These are the first 1,000 rows. On the command line, `workbench query --json` returns them all.</p>}
          {named(tile) && !data.problem && <Keep sql={kept.sql} views={project?.views ?? []} tile={tile} />}
        </section>
      )}
    </>
  )
}

/** Whether every column the mark needs is chosen, as the server asks of a tile in a file. */
const named = (tile: Tile) => tile.mark !== 'table' && tile.x !== null && tile.y !== null && (tile.mark !== 'cells' || tile.color !== null)

function Names({ schema, names, pick }: { schema: string; names: string[]; pick: (name: string) => void }) {
  return (
    <>
      <dt>{schema}</dt>
      <dd>
        {names.map((name) => (
          <button key={name} className="tag" onClick={() => pick(`${schema}.${name}`)}>
            {name}
          </button>
        ))}
      </dd>
    </>
  )
}

function Build({ table, tile, set }: { table: Table; tile: Tile; set: (tile: Tile) => void }) {
  return (
    <div className="filters">
      <label>
        <span className="muted">draw as</span>
        <select aria-label="draw as" value={tile.mark} onChange={(event) => set({ ...tile, mark: event.target.value as Mark })}>
          {Object.keys(MARKS).map((mark) => (
            <option key={mark}>{mark}</option>
          ))}
        </select>
      </label>
      {MARKS[tile.mark].map((channel) => (
        <label key={channel}>
          <span className="muted">{channel}</span>
          <select aria-label={channel} value={tile[channel] ?? ''} onChange={(event) => set({ ...tile, [channel]: event.target.value || null })}>
            <option value="">–</option>
            {Object.keys(table.columns).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      ))}
    </div>
  )
}

/** The files that put this chart on a dashboard. */
function Keep({ sql, views, tile }: { sql: string; views: string[]; tile: Tile }) {
  const view = views.includes(sql.trim()) ? sql.trim() : null
  const channels = MARKS[tile.mark].filter((channel) => tile[channel] !== null).map((channel) => `    ${channel}: ${tile[channel]}`)
  return (
    <details>
      <summary>Keep it on a dashboard</summary>
      {!view && <Snippet file="views/your_view.sql" text={`${sql.trim()}\n`} />}
      <Snippet
        file="dashboards/your_dashboard.yaml, under tiles:"
        text={[`  - title: Your chart`, `    view: ${view ?? 'your_view'}`, `    mark: ${tile.mark}`, ...channels, ''].join('\n')}
      />
    </details>
  )
}
