/** One entry of the model on screen: where each dimension goes, the chart, and what each case comes to. */
import { Children, lazy, Suspense, useMemo, useState, type DragEvent } from 'react'

import { useDashboard, usePin, useProject, useSaveBoard, useTile, type Cell, type How, type Row, type Shown, type Table, type Tile } from './api'
import { TileChart } from './chart'
import { Grid, Pivot } from './DataTable'
import { change, label, short } from './format'
import { Menu, Pick, Problems, Segment, Whole } from './parts'
import { go, link } from './place'
import { isPart, PARTS } from './steps'
import { across, BLANK, CHANNELS, choices, closer, drawnAs, isLong, kindOf, labels, moved, nameOf, onBoard, ranged, stepping, tileOf, type Channel, type Drawn, type Scope, type View } from './view'
import { figuresIn, useWorkspace } from './workspace'

/** KaTeX loads with the first maths that is shown. Where it does not load, the maths is there as it is written. */
const Tex = lazy(() => import('./Math').then(({ Tex }) => ({ default: Tex }), () => ({ default: ({ source }: { source: string }) => <pre>{source}</pre> })))

const MARKS: Record<Drawn, string> = { area: 'Area', line: 'Line', duration: 'Duration curve', bar: 'Bars', cells: 'Heat map', days: 'Hour by day', map: 'Map', table: 'Table' }
const WELLS: Record<Channel, string> = { x: 'Across', color: 'Colour', facet: 'Panels' }
const HOWS: (readonly [How, string])[] = [['sum', 'Added up'], ['mean', 'Average'], ['max', 'Highest'], ['min', 'Lowest']]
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
  const { setView, setKept } = useWorkspace()
  const { data, error, isPlaceholderData } = useTile(tileOf(view, scope))
  const { entry } = scope
  const price = kindOf(entry) === 'dual'
  const only = (dim: string, one: string) => setKept({ range: scope.range, keep: { ...scope.keep, [dim]: scope.keep[dim]?.length === 1 && scope.keep[dim][0] === one ? [] : [one] } })
  const alone = view.color && view.color !== 'scenario' && !stepping(view, scope, view.color).on
  const zoom = (first: Cell, last: Cell) => {
    const [next, kept] = closer(view, scope, view.x!, first, last)
    setKept(kept, next)
  }
  const held = Object.keys(view.at).filter((dim) => labels(scope, dim).length > 1)
  const long = entry.dims.filter((dim) => (isLong(scope, dim) || dim in scope.range) && !(dim in view.at))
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
        <Whole of={data} what="This chart" className={isPlaceholderData ? 'waiting' : undefined}>
          <Drawing shown={data} labels={data.labels} pick={alone ? (one) => only(view.color!, one) : undefined} zoom={isPart(stepping(view, scope, view.x!).on) ? undefined : zoom} height={320} />
          <Alike shown={data} cases={scope.cases} />
        </Whole>
      ) : (
        <p className="note">Reading the runs…</p>
      )}
      {held.length + long.length > 0 && (
        <div className="held">
          {long.map((dim) => (
            <Range key={dim} dim={dim} scope={scope} view={view} />
          ))}
          {held.map((dim) => (
            <Pick key={dim} name={dim} of={labels(scope, dim)} on={view.at[dim]!} pick={(one, sliding) => setView({ ...view, at: { ...view.at, [dim]: one } }, sliding)} />
          ))}
        </div>
      )}
      <Figures />
    </>
  )
}

interface Drawable {
  shown: Shown
  labels: Record<string, Row[string][]>
  pick?: (label: string) => void
  zoom?: (first: Cell, last: Cell) => void
  height?: number
  fills?: 'wanted' | 'least'
  as?: string
}

/** The rows of a tile as its chart or its table with, under it, what was done to them; or the problem it has. */
export function Drawing({ shown, labels, pick, zoom, height, fills, as = shown.mark }: Drawable) {
  const tile = useMemo(() => ('problem' in shown ? shown : { ...shown, unit: shown.unit || (shown.measured ?? '') }), [shown])
  if ('problem' in tile) return <Problems error={tile.problem} />
  return (
    <>
      {as === 'table' ? <Pivot tile={tile} table={tile} labels={labels} /> : <TileChart tile={tile} table={tile} labels={labels} pick={pick} zoom={zoom} height={height} fills={fills} />}
      {tile.said && <p className="note said">{tile.said}</p>}
      {tile.mind?.map((one) => (
        <p key={one} className="note mind">
          {one}
        </p>
      ))}
    </>
  )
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
  const usual = (dim: string) => scope.entry.usual[dim]?.how ?? 'mean'
  const put = (dim: string, to: Place) => setView(moved(view, dim, to, scope))
  const together = scope.entry.dims.filter((dim) => dim in view.over && !CHANNELS.some((one) => view[one] === dim))
  const others: Partial<Record<Drawn, Partial<Record<Channel, string>>>> = { cells: { color: 'Down' }, days: { color: 'Down' }, duration: { x: 'Sorted over' }, map: { x: 'Places', color: 'Slices' } }
  const titled = (channel: Channel) => others[view.mark!]?.[channel] ?? WELLS[channel]
  const chip = (dim: string, text = dim) => <Chip key={dim} dim={dim} text={text} scope={scope} view={view} put={(to) => put(dim, to)} />
  return (
    <div className="wells">
      {CHANNELS.map((channel) => (
        <Well key={channel} title={titled(channel)} drop={(dim) => put(dim, channel)}>
          {channel === 'color' && view.mark === 'days' && <span className="note">hour of the day</span>}
          {view[channel] && [chip(view[channel]), <Steps key="steps" dim={view[channel]} scope={scope} view={view} />, ...(channel === 'x' ? view.sorted.map((dim) => chip(dim)) : [])]}
        </Well>
      ))}
      <Well title="Put together" drop={(dim) => dim !== 'scenario' && put(dim, usual(dim))}>
        {together.map((dim) => (
          <span key={dim} className="pair">
            {chip(dim)}
            <Choice name={`How ${dim} is put together`} of={HOWS} on={view.over[dim]!} pick={(how) => put(dim, how as How)} />
          </span>
        ))}
      </Well>
      <Well title="One at a time" drop={(dim) => put(dim, 'at')}>
        {Object.entries(view.at).map(([dim, one]) => chip(dim, `${dim} ${label(one)}`))}
      </Well>
      <Segment of={choices(view, scope).map((mark) => [mark, MARKS[mark]] as const)} on={view.mark!} pick={(mark) => setView(drawnAs(view, mark, scope))} name="Draw as" />
    </div>
  )
}

/** What a long scale on the chart is cut into, and what is drawn of each step. */
function Steps({ dim, scope, view }: { dim: string; scope: Scope; view: View }) {
  const { setView } = useWorkspace()
  const { on, of, room, whole } = stepping(view, scope, dim)
  if (of.length === 0 || !(isLong(scope, dim) || on)) return null
  const every = labels(scope, dim).length
  const chosen = view.every[dim]
  const step = (one: string) => PARTS[one]?.words ?? `Each ${Number(one) ? `${one} ${dim}s` : one}`
  const auto = stepping({ ...view, every: {} }, scope, dim).on
  const fits = `${auto ? step(auto.every) : 'All'}, as it fits`
  const steps: Options = [['', fits], ...(whole ? [['1', `All ${every.toLocaleString('en')}`, every > room] as const] : []), ...of.map((one) => [one.every, step(one.every), one.points > room] as const)]
  const pick = (one: string) => {
    const { [dim]: _, ...others } = view.every
    setView({ ...view, every: one ? { ...others, [dim]: one } : others })
  }
  return (
    <>
      <Choice name={`Steps of ${dim}`} of={steps} on={chosen ?? ''} pick={pick} />
      {on && <Choice name={`What is drawn of each step of ${dim}`} of={HOWS} on={view.over[dim] ?? 'mean'} pick={(how) => setView({ ...view, over: { ...view.over, [dim]: how as How } })} />}
    </>
  )
}

type Options = (readonly [value: string, words: string, tooMany?: boolean])[]
function Choice({ name, of, on, pick }: { name: string; of: Options; on: string; pick: (one: string) => void }) {
  return (
    <select className="choice" aria-label={name} title={name} value={on} onChange={(event) => pick(event.target.value)}>
      {of.map(([value, words, tooMany]) => (
        <option key={value} value={value} disabled={tooMany}>
          {words}
          {tooMany && ', once you look closer'}
        </option>
      ))}
    </select>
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
      {Children.toArray(children).length ? children : <span>–</span>}
    </div>
  )
}

/** A dimension, and the menu of what can be done with it. What its maths says of it is marked as usual. */
function Chip({ dim, text, scope, view, put }: { dim: string; text: string; scope: Scope; view: View; put: (to: Place) => void }) {
  const usual = scope.entry.usual[dim]
  const down = view.mark === 'cells' || view.mark === 'days'
  const now = CHANNELS.find((one) => view[one] === dim || (one === 'x' && across(view).includes(dim))) ?? view.over[dim] ?? 'at'
  const runs = view.mark === 'duration' ? 'Sorted' : view.mark === 'map' ? 'At its place' : 'Across the chart'
  const apart: [Place, string][] = [['x', runs], ['color', down ? 'Down the side' : view.mark === 'map' ? 'In slices' : 'In colours'], ['facet', 'A panel each']]
  const item = ([to, words]: readonly [string, string, ...unknown[]], close: () => void) => (
    <button key={to} aria-current={to === now || undefined} onClick={() => (close(), put(to as Place))}>
      {words}
      {to === usual?.how && <small>usual{usual.why && `: ${usual.why}`}</small>}
    </button>
  )
  return (
    <Menu button={text} className="chip" title="Drag it to another place, or click" draggable onDragStart={(event) => event.dataTransfer.setData('text/dimension', dim)}>
      {(close) => (
        <>
          <p>Show each {dim}</p>
          {apart.map((one) => item(one, close))}
          {dim !== 'scenario' && (
            <>
              <p>One number for all of them</p>
              {HOWS.map((one) => item(one, close))}
            </>
          )}
          <p>One {dim} at a time</p>
          {item(['at', 'Choose which'], close)}
        </>
      )}
    </Menu>
  )
}

/** The part of a long scale that is looked at, by its first and its last label. */
function Range({ dim, scope, view }: { dim: string; scope: Scope; view: View }) {
  const { setKept } = useWorkspace()
  const { kind, labels: all } = scope.dims[dim]!
  const text = (one: string) => (kind === 'time' ? one.slice(0, 10) : one)
  const [first, last] = [text(String(all[0])), text(String(all.at(-1)))]
  const [from, to] = (scope.range[dim] ?? [first, last]).map(text) as [string, string]
  const before = (a: string, b: string) => (kind === 'time' ? a < b : +a < +b)
  const end = (name: string, on: string, pick: (one: string) => void) => <End key={name + on} name={`${dim}, ${name}`} kind={kind === 'time' ? 'date' : 'number'} on={on} first={first} last={last} pick={pick} />
  const keep = (a: string, b: string) => setKept(ranged(scope, dim, a, b))
  return (
    <div className="pick" role="group" aria-label={`Part of ${dim}`}>
      <span className="note">{dim}</span>
      {end('from', from, (one) => keep(one, before(to, one) ? last : to))}
      <span className="note">to</span>
      {end('to', to, (one) => keep(before(one, from) ? first : from, one))}
      {scope.range[dim] ? (
        <button className="btn" onClick={() => keep(first, last)}>
          Show all of it
        </button>
      ) : (
        view.x === dim && (view.mark === 'line' || view.mark === 'area') && !isPart(stepping(view, scope, dim).on) && <span className="note hint">or drag over the chart</span>
      )}
    </div>
  )
}

/** One end of a range. What is typed counts once it is on the scale, so that half a year is not a year. */
function End({ name, kind, on, first, last, pick }: { name: string; kind: string; on: string; first: string; last: string; pick: (one: string) => void }) {
  const [typed, setTyped] = useState(on)
  const take = (input: HTMLInputElement) => input.value !== on && input.value !== '' && input.validity.valid && pick(input.value)
  return (
    <input
      type={kind} aria-label={name} value={typed} min={first} max={last}
      onChange={(event) => (setTyped(event.target.value), kind === 'date' && take(event.target))}
      onBlur={(event) => take(event.target) || setTyped(on)}
      onKeyDown={(event) => event.key === 'Enter' && take(event.currentTarget)}
    /> // prettier-ignore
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
  /** Where the tile was that it takes the place of, and how it looked, if it is still the same kind of chart. */
  const looks = (like: Tile = BLANK) => ({
    place: like.place,
    ...(like.mark === tileOf(view, scope, '').mark && { axis: like.axis, order: like.order }),
  })
  const tile = (filters: Parameters<typeof onBoard>[1], like?: Tile) =>
    onBoard({ ...tileOf(view, scope, like?.title ?? sentence(title)), ...looks(like), unit: scope.entry.unit === null ? (like?.unit ?? '') : '', description: like?.description ?? '' }, filters)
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

/** A row a case, under the names *called* gives them and with what there is to say *about* each, and a column a figure. */
export function FigureTable({ table, called = {}, about }: { table: Table; called?: Record<string, string>; about?: (name: string) => string | undefined }) {
  const names = figuresIn(table)
  const [first] = table.rows
  const by = (name: string, row: Row) => (row !== first && typeof first![name] === 'number' && typeof row[name] === 'number' ? change(first![name], row[name]) : '')
  const moves = names.filter((name) => table.rows.some((row) => by(name, row) !== ''))
  return (
    <Grid head={['', ...names.map((name) => name.replaceAll('_', ' '))]} label="Key figures">
      {table.rows.map((row) => (
        <tr key={String(row.scenario)}>
          <th scope="row">
            {called[String(row.scenario)] ?? String(row.scenario)}
            {about && <small className="about">{about(String(row.scenario))}</small>}
          </th>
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
      <p className="note">{[entry.dims.length ? entry.dims.join(' × ') : 'one number a run', entry.unit && `in ${entry.unit}`].filter(Boolean).join(', ')}</p>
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
