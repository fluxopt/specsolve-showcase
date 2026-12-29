/** The dashboards of the project: charts side by side, each a few lines of a file that this page can rewrite. */
import { useEffect, useState } from 'react'

import { bare, drafts, filed, useDashboard, useSaveBoard, useSolve, type Dashboard, type Draft, type Filter, type Shown } from './api'
import { Drawing, Unsolved } from './Explore'
import { label } from './format'
import { Pick, Problems, Segment, Whole } from './parts'
import { go, link, said } from './place'
import { keep as query } from './Sql'
import { Differences, KeyFigures } from './Summary'
import { asked, nameOf, viewOf } from './view'
import { useWorkspace } from './workspace'

export function Boards() {
  const { place, project, cases, chosen } = useWorkspace()
  const name = place.name || Object.keys(project.dashboards)[0]!
  if (cases.length === 0) return <Unsolved />
  return (
    <>
      <nav className="boards" aria-label="Boards">
        {Object.entries(project.dashboards).map(([one, title]) => (
          <a key={one} href={link('boards', one, { case: chosen })} aria-current={one === name ? 'page' : undefined}>
            {title}
          </a>
        ))}
      </nav>
      <Board key={name} name={name} />
    </>
  )
}

function Board({ name }: { name: string }) {
  const { place, cases } = useWorkspace()
  const chosen = new URLSearchParams([...place.asked].filter(([column]) => column !== 'case'))
  const one = chosen.getAll('scenario').filter((name) => cases.includes(name))
  const { data, error, isPlaceholderData } = useDashboard(name, said(chosen, 'scenario', one.length ? one : cases))
  const [draft, setDraft] = useState(drafts.get(name) ?? null)
  const save = useSaveBoard()
  const change = (next: Draft | null) => {
    if (next) drafts.set(name, next)
    else drafts.delete(name)
    setDraft(next)
  }
  useEffect(() => {
    if (!draft) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [draft])
  if (error) return <Problems error={error} />
  if (!data) return <p className="note">Reading the runs…</p>
  const fits = draft?.digest === data.digest
  const now: Draft = draft && fits ? draft : { digest: data.digest, title: data.title, tiles: data.tiles.map((tile, was) => ({ was, title: tile.title })) }
  const swap = (at: number, by: number) => {
    const tiles = [...now.tiles]
    ;[tiles[at], tiles[at + by]] = [tiles[at + by]!, tiles[at]!]
    change({ ...now, tiles })
  }
  const keep = () => {
    const tiles = now.tiles.map(({ was, title }) => ({ was, tile: { ...bare(data.tiles[was]!), title } }))
    save.mutate({ name, board: { digest: now.digest, title: now.title, description: data.description, ...filed(data), tiles } }, { onSuccess: () => change(null) })
  }
  return (
    <>
      <div className="head">
        <div className="grow">
          <h1>
            <input className="title" aria-label="Title of the board" value={now.title} onChange={(event) => change({ ...now, title: event.target.value })} />
          </h1>
          <p className="lede">{data.description}</p>
        </div>
      </div>
      {draft && (fits || !save.isPending) && (
        <div className="notice" role="status">
          <span className="grow">
            {fits ? 'Your changes are not in ' : 'Your changes no longer fit '}
            <code>dashboards/{name}.yaml</code>
            {fits ? ' yet.' : ', which has changed in the meantime.'}
          </span>
          {fits && (
            <button className="btn go" disabled={save.isPending} onClick={keep}>
              Save
            </button>
          )}
          <button className="btn" onClick={() => (save.reset(), change(null))}>
            Discard
          </button>
          {save.error && <Problems error={save.error} />}
        </div>
      )}
      <Filters filters={data.filters} />
      <div className={isPlaceholderData ? 'board waiting' : 'board'}>
        {now.tiles.map(({ was, title }, at) => {
          const tile = data.tiles[was]
          if (!tile) return null
          return (
            <TileCard
              key={was}
              tile={{ ...tile, title }}
              at={was}
              name={name}
              board={data}
              rename={(words) => change({ ...now, tiles: now.tiles.with(at, { was, title: words }) })}
              earlier={at > 0 ? () => swap(at, -1) : undefined}
              later={at < now.tiles.length - 1 ? () => swap(at, 1) : undefined}
              remove={now.tiles.length > 1 ? () => change({ ...now, tiles: now.tiles.toSpliced(at, 1) }) : undefined}
            />
          )
        })}
      </div>
    </>
  )
}

/** What the board is cut by. Which cases there are is ticked on the left, so of a board of one, only which of them. */
function Filters({ filters }: { filters: Filter[] }) {
  const { place, cases } = useWorkspace()
  const shown = filters.flatMap((filter) => {
    if (filter.column !== 'scenario') return filter
    return filter.pick === 'one' && cases.length > 1 ? { ...filter, options: filter.options.filter((name) => cases.includes(String(name))) } : []
  })
  if (shown.length === 0) return null
  const pick = (filter: Filter, some: string[], quietly = false) =>
    go(link(place.tab, place.name, said(place.asked, filter.column, some.length < filter.options.length ? some : [])), quietly)
  return (
    <div className="held filters">
      {shown.map((filter) => {
        const options = filter.options.map(String)
        const chosen = filter.chosen.map(String)
        if (filter.pick === 'one') return <Pick key={filter.column} name={filter.column} of={options} on={chosen[0]!} pick={(one, sliding) => pick(filter, [one], sliding)} />
        const toggled = (one: string) => (chosen.includes(one) ? chosen.filter((other) => other !== one) : [...chosen, one])
        return (
          <div key={filter.column} className="pick" role="group" aria-label={filter.column}>
            <span className="note">{filter.column}</span>
            {filter.options.map((option) => (
              <button key={String(option)} className="toggle" aria-pressed={chosen.includes(String(option))} onClick={() => pick(filter, toggled(String(option)))}>
                {label(option)}
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )
}

interface Placed {
  tile: Shown
  /** Its place in the file. */
  at: number
  name: string
  board: Dashboard
  rename: (title: string) => void
  earlier?: () => void
  later?: () => void
  remove?: () => void
}

/** One tile: its chart, with the numbers behind it one click away, and the way back to where it can be changed. */
function TileCard({ tile, at, name, board, rename, earlier, later, remove }: Placed) {
  const [as, setAs] = useState<'chart' | 'table'>('chart')
  const { cases } = useWorkspace()
  const wide = tile.facet !== null || tile.mark === 'table'
  const open = () => {
    if (tile.show === null) {
      query({ sql: tile.view!, tile: bare(tile) })
      go(link('sql'))
      return
    }
    const found = viewOf(tile, board.filters)
    go(link('explore', '', { ...asked(found.view, found.kept, found.cases.length ? found.cases : cases), from: `${name}:${at}` }))
  }
  return (
    <section className={wide ? 'tile wide' : 'tile'} aria-label={tile.title}>
      <header>
        <input className="title" aria-label={`Title of ${tile.title}`} value={tile.title} onChange={(event) => rename(event.target.value)} />
        {tile.mark !== 'table' && 'rows' in tile && (
          <Segment of={[['chart', 'Chart'], ['table', 'Table']] as const} on={as} pick={setAs} name={`${tile.title} as`} />
        )}
        {!tile.summary && (
          <button title={tile.show ? `Open ${nameOf(tile.show)} in the explorer` : `Open the view ${tile.view}`} onClick={open}>
            Open
          </button>
        )}
        <button aria-label={`Move ${tile.title} earlier`} title="Move earlier" disabled={!earlier} onClick={earlier}>
          ←
        </button>
        <button aria-label={`Move ${tile.title} later`} title="Move later" disabled={!later} onClick={later}>
          →
        </button>
        <button aria-label={`Remove ${tile.title}`} title={remove ? 'Remove' : 'A board keeps its last tile'} disabled={!remove} onClick={remove}>
          ✕
        </button>
      </header>
      {tile.description && <p className="note">{tile.description}</p>}
      <Whole of={board} what="This tile">
        {tile.summary === 'figures' ? <KeyFigures /> : tile.summary ? <Differences /> : <Drawing shown={tile} labels={board.labels} as={as === 'table' ? 'table' : tile.mark} height={230} />}
      </Whole>
    </section>
  )
}

/** The cases on screen whose files have changed since the run that is drawn. */
export function Stale() {
  const { known, cases } = useWorkspace()
  const solve = useSolve()
  const names = known.filter((one) => cases.includes(one.name) && one.status?.state === 'changed' && !one.job).map((one) => one.name)
  if (names.length === 0) return null
  return (
    <div className="notice">
      <span className="grow">
        <b>{names.length > 3 ? `${names.length} cases` : names.join(', ')}</b> changed since {names.length === 1 ? 'it was' : 'they were'} solved. The page draws the old run.
      </span>
      <button className="btn" onClick={() => solve.mutate(names.map((scenario) => ({ scenario, levers: {} })))}>
        Solve again
      </button>
    </div>
  )
}
