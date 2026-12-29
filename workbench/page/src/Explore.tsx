/** One entry of the model on screen: where each dimension goes, the chart, and what each case comes to. */
import { lazy, Suspense, useState, type DragEvent } from 'react'

import { useDashboard, usePin, useProject, useSaveBoard, useTile, type Row, type Shown, type Table, type Tile } from './api'
import { TileChart } from './chart'
import { Grid, Pivot } from './DataTable'
import { change, short } from './format'
import { Menu, Pick, Problems, Segment } from './parts'
import { go, link } from './place'
import { CHANNELS, kindOf, labels, marks, moved, nameOf, onBoard, tileOf, type Channel, type Drawn, type How, type Scope, type View } from './view'
import { figuresIn, useWorkspace } from './workspace'

/** KaTeX loads with the first maths that is shown. */
const Tex = lazy(() => import('./Math').then(({ Tex }) => ({ default: Tex })))

const MARKS: Record<Drawn, string> = { area: 'Area', line: 'Line', bar: 'Bars', cells: 'Heat map', table: 'Table' }
const WELLS: Record<Channel, string> = { x: 'Across', color: 'Colour', facet: 'Panels' }
type Place = Channel | 'at' | How

export function Explore() {
  const { scope, view, place, cases } = useWorkspace()
  const show = place.asked.get('show')
  if (cases.length && !scope && show)
    return (
      <>
        <h1>{show}</h1>
        <p className="lede">The model has no entry of that name. A price is written with its schema, as in dual.balance. Pick another one on the left.</p>
      </>
    )
  if (!scope || !view) return <Unsolved />
  return <Explorer scope={scope} view={view} />
}

export function Unsolved() {
  return (
    <>
      <h1>Nothing is solved yet</h1>
      <p className="lede">Charts are drawn from the answers of the cases on the left. Solve them with the button at the top right.</p>
    </>
  )
}

function Explorer({ scope, view }: { scope: Scope; view: View }) {
  const { setView, setKeep } = useWorkspace()
  const { data, error, isPlaceholderData } = useTile(tileOf(view, scope))
  const { entry } = scope
  const price = kindOf(entry) === 'dual'
  const only = (dim: string, one: string) => dim !== 'scenario' && setKeep(dim, scope.keep[dim]?.length === 1 && scope.keep[dim][0] === one ? [] : [one])
  const held = Object.keys(view.at).filter((dim) => labels(scope, dim).length > 1)
  return (
    <>
      <div className="head">
        <div>
          <h1>{nameOf(entry.table)}</h1>
          <p className="lede">
            {sentence(entry.description)}
            {price && '. Shown is its price: how far the objective of a solve moves when the limit moves by one.'}
          </p>
        </div>
        <Pinning scope={scope} view={view} />
      </div>
      <Wells scope={scope} view={view} />
      {error ? (
        <Problems error={error} />
      ) : data ? (
        <div className={isPlaceholderData ? 'waiting' : undefined}>
          <Drawing shown={data} labels={data.labels} pick={view.color ? (one) => only(view.color!, one) : undefined} height={320} />
          <Alike shown={data} cases={scope.cases} />
        </div>
      ) : (
        <p className="note">Reading the runs…</p>
      )}
      {held.length > 0 && (
        <div className="held">
          {held.map((dim) => (
            <Pick key={dim} name={dim} of={labels(scope, dim)} on={view.at[dim]!} pick={(one, sliding) => setView({ ...view, at: { ...view.at, [dim]: one } }, sliding)} />
          ))}
        </div>
      )}
      <Figures />
    </>
  )
}

/** The rows of a tile as its chart or its table, or the problem it has. */
export function Drawing({ shown, labels, pick, height, as = shown.mark }: { shown: Shown; labels: Record<string, Row[string][]>; pick?: (label: string) => void; height?: number; as?: string }) {
  if ('problem' in shown) return <Problems error={shown.problem} />
  if (as === 'table') return <Pivot tile={shown} table={shown} labels={labels} />
  return <TileChart tile={shown} table={shown} labels={labels} pick={pick} height={height} />
}

/** Say that cases have the very same numbers, whose lines would lie on each other. */
function Alike({ shown, cases }: { shown: Shown; cases: string[] }) {
  if (!('rows' in shown) || cases.length < 2 || !('scenario' in shown.columns)) return null
  const said = cases.map((name) => JSON.stringify(shown.rows.filter((row) => row.scenario === name).map((row) => JSON.stringify({ ...row, scenario: null })).sort()))
  const none = cases.filter((_, at) => said[at] === '[]')
  if (none.length) return <p className="note">{none.join(' and ')} {none.length === 1 ? 'has' : 'have'} no such entry.</p>
  return new Set(said).size === 1 ? <p className="note">{cases.join(' and ')} have the same numbers here.</p> : null
}

/** Each dimension as a chip on the place it has. A chip is dragged to another, or moved by its menu. */
function Wells({ scope, view }: { scope: Scope; view: View }) {
  const { setView } = useWorkspace()
  const put = (dim: string, to: Place) => setView(moved(view, dim, to, scope))
  const held = [...Object.keys(view.at), ...Object.keys(view.over)]
  const chip = (dim: string, text = dim) => <Chip key={dim} dim={dim} text={text} put={(to) => put(dim, to)} />
  const said = (dim: string) => (view.over[dim] === 'sum' ? `${dim}, added up` : view.over[dim] === 'mean' ? `${dim}, averaged` : `${dim} ${view.at[dim]}`)
  return (
    <div className="wells">
      {CHANNELS.map((channel) => (
        <Well key={channel} title={channel === 'color' && view.mark === 'cells' ? 'Down' : WELLS[channel]} drop={(dim) => put(dim, channel)}>
          {view[channel] && chip(view[channel])}
        </Well>
      ))}
      <Well title="Held" drop={(dim) => put(dim, 'at')}>
        {held.map((dim) => chip(dim, said(dim)))}
      </Well>
      <Segment of={marks(view, scope).map((mark) => [mark, MARKS[mark]] as const)} on={view.mark!} pick={(mark) => setView({ ...view, mark })} name="Draw as" />
    </div>
  )
}

function Well({ title, drop, children }: { title: string; drop: (dim: string) => void; children: React.ReactNode }) {
  const [over, setOver] = useState(false)
  const dropped = (event: DragEvent) => {
    event.preventDefault()
    setOver(false)
    const dim = event.dataTransfer.getData('text/dimension')
    if (dim) drop(dim)
  }
  return (
    <div className={over ? 'well over' : 'well'} role="group" aria-label={title} onDragOver={(event) => (event.preventDefault(), setOver(true))} onDragLeave={() => setOver(false)} onDrop={dropped}>
      <span>{title}</span>
      {Array.isArray(children) ? (children.length ? children : <span>–</span>) : (children ?? <span>–</span>)}
    </div>
  )
}

function Chip({ dim, text, put }: { dim: string; text: string; put: (to: Place) => void }) {
  const places: [Place, string][] = [
    ['x', 'Across the chart'],
    ['color', 'As colour'],
    ['facet', 'One panel each'],
    ['at', 'Hold one at a time'],
    ...(dim === 'scenario' ? [] : ([['sum', 'Add up'], ['mean', 'Average']] as [Place, string][])),
  ]
  return (
    <Menu button={text} className="chip" title="Drag it to another place, or click" draggable onDragStart={(event) => event.dataTransfer.setData('text/dimension', dim)}>
      {(close) => (
        <>
          <p>Show {dim}</p>
          {places.map(([to, words]) => (
            <button key={to} onClick={() => (close(), put(to))}>
              {words}
            </button>
          ))}
        </>
      )}
    </Menu>
  )
}

/** Keep the chart: in place of the tile it was opened from, on a board that is there, or on a new one. */
function Pinning({ scope, view }: { scope: Scope; view: View }) {
  const { place, project } = useWorkspace()
  const [board, at] = (place.asked.get('from') ?? '').split(':')
  const { data: origin } = useDashboard(board && at ? board : '', new URLSearchParams())
  const from = origin?.tiles[Number(at)]
  const pin = usePin()
  const save = useSaveBoard()
  const title = scope.entry.description || nameOf(view.show)
  const tile = (filters: Parameters<typeof onBoard>[1], like?: Tile) =>
    onBoard({ ...tileOf(view, scope, like?.title ?? sentence(title)), unit: like?.unit ?? '', description: like?.description ?? '' }, filters)
  const add = (name: string, index: number | null = null) =>
    pin.mutate({ name, at: index, of: (found) => tile(found.filters, index === null ? undefined : found.tiles[index]) }, { onSuccess: () => go(link('boards', name)) })
  const create = (words: string) => {
    const name = words.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
    const filters = [{ column: 'scenario', pick: 'many' as const }]
    save.mutate(
      { name, board: { digest: null, title: words, description: '', filters: { scenario: 'many' }, tiles: [{ was: null, tile: tile(filters) }] } },
      { onSuccess: () => go(link('boards', name)) },
    )
  }
  const error = pin.error ?? save.error
  return (
    <div className="act">
      {from?.show && (
        <button className="btn go" disabled={pin.isPending} onClick={() => add(board!, Number(at))}>
          Update “{from.title}”
        </button>
      )}
      <Menu button="Add to board" className="btn">
        {(close) => (
          <>
            {Object.entries(project.dashboards).map(([name, words]) => (
              <button key={name} onClick={() => (close(), add(name))}>
                {words}
              </button>
            ))}
            <form onSubmit={(event) => (event.preventDefault(), close(), create(String(new FormData(event.currentTarget).get('title')).trim()))}>
              <input name="title" required placeholder="A new board" aria-label="Title of a new board" />
              <button className="btn">Create</button>
            </form>
          </>
        )}
      </Menu>
      {error && <Problems error={error} />}
    </div>
  )
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The key figures of the cases that are ticked, each beside how far it is from the first. */
export function Figures() {
  const { cases, known, figures } = useWorkspace()
  const rows = cases.map((name) => known.find((one) => one.name === name)?.figures).filter((row) => row != null)
  if (!figures || rows.length === 0) return null
  return (
    <section className="figures" aria-label="Key figures">
      <FigureTable table={{ columns: figures.columns, rows }} />
      <p className="note">{figures.note}</p>
    </section>
  )
}

/** A row a case, under the names *called* gives them, and a column a figure. */
export function FigureTable({ table, called = {} }: { table: Table; called?: Record<string, string> }) {
  const names = figuresIn(table)
  const [first] = table.rows
  const by = (name: string, row: Row) => (row !== first && typeof first![name] === 'number' && typeof row[name] === 'number' ? change(first![name], row[name]) : '')
  const moves = names.filter((name) => table.rows.some((row) => by(name, row) !== ''))
  return (
    <Grid head={['', ...names.map((name) => name.replaceAll('_', ' '))]} label="Key figures">
      {table.rows.map((row) => (
        <tr key={String(row.scenario)}>
          <th scope="row">{called[String(row.scenario)] ?? String(row.scenario)}</th>
          {names.map((name) => (
            <td key={name}>
              <b>{typeof row[name] === 'number' ? short(row[name] + 0) : '–'}</b>
              {moves.includes(name) && <small className="by">{by(name, row)}</small>}
            </td>
          ))}
        </tr>
      ))}
    </Grid>
  )
}

/** The right side: what the entry is, its maths, and what it is made from and used by. */
export function Details() {
  const { scope, entries, to } = useWorkspace()
  const { data: project } = useProject()
  if (!scope) return null
  const { entry } = scope
  const kind = kindOf(entry)
  const used = entries.filter((one) => one.uses.includes(entry.table)).map((one) => one.table)
  const links = (some: string[]) => (
    <div className="links">
      {some.map((table) => (
        <a key={table} href={to(table)} title={entries.find((one) => one.table === table)?.description}>
          <code>{nameOf(table)}</code>
        </a>
      ))}
    </div>
  )
  return (
    <>
      <h2>{nameOf(entry.table)}</h2>
      <p>{sentence(entry.description)}</p>
      <p className="note">{entry.dims.length ? entry.dims.join(' × ') : 'one number a run'}</p>
      {entry.scenarios.length > 0 && entry.scenarios.length < Object.keys(project?.scenarios ?? {}).length && <p className="note">Only {entry.scenarios.join(' and ')} {entry.scenarios.length === 1 ? 'has' : 'have'} it.</p>}
      {entry.tex && (
        <>
          <h3>{kind === 'dual' ? 'The rule' : kind === 'expression' ? 'How it is worked out' : 'Its bounds'}</h3>
          <Suspense fallback={<p className="note">Typesetting…</p>}>
            <Tex source={entry.tex} />
          </Suspense>
        </>
      )}
      {entry.uses.length > 0 && (
        <>
          <h3>Made from</h3>
          {links(entry.uses)}
        </>
      )}
      {used.length > 0 && (
        <>
          <h3>Used by</h3>
          {links(used)}
        </>
      )}
      {entry.text && (
        <>
          <h3>Where it comes from</h3>
          <code>{entry.file}</code>
          <pre>{entry.text.trim()}</pre>
        </>
      )}
    </>
  )
}
