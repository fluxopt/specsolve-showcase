/** The dashboards of the project: charts side by side, each a few lines of a file that this page can rewrite. */
import { useEffect, useMemo, useState } from 'react'

import { another, boardFile, filed, placed, useDashboard, useSaveBoard, useSolve, type Draft, type Filter, type Sketch, type Tile } from './api'
import { redone, stepped, undone, useDraft } from './drafts'
import { Unsolved } from './Explore'
import { label } from './format'
import { Kept, Menu, Pick, Problems } from './parts'
import { go, link, said } from './place'
import { printPage } from './save'
import { Tiles } from './Tiles'
import { BLANK } from './view'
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
  const [draft, change] = useDraft<Draft>(boardFile(name))
  const [added, setAdded] = useState<string | null>(null)
  const save = useSaveBoard()
  const read = useMemo(() => data && { title: data.title, description: data.description, tiles: data.tiles.map(placed) }, [data])
  const fits = draft?.digest === data?.digest
  const current: Draft | null = draft && fits ? draft : data && read ? { digest: data.digest, past: [], now: read, next: [], of: null } : null
  useUndo(() => current?.past.length && change(undone(current)), () => current?.next.length && change(redone(current)))
  if (error) return <Problems error={error} />
  if (!data || !current) return <p className="note">Reading the runs…</p>
  const { now } = current
  const edit = (next: Partial<Sketch>, of: string | null = null) => change(stepped(current, { ...now, ...next }, of))
  const add = (tile: Partial<Tile>) => {
    const id = another()
    setAdded(id)
    edit({ tiles: [...now.tiles, { id, was: null, of: null, tile: { ...BLANK, ...tile } }] }, `text of ${id}`)
  }
  const keep = () => {
    const tiles = now.tiles.map(({ was, tile }) => ({ was, tile }))
    save.mutate({ name, board: { digest: current.digest, title: now.title, description: now.description, ...filed(data), tiles } }, { onSuccess: () => change(null) })
  }
  return (
    <div className="board-page">
      <div className="head">
        <div className="grow">
          <h1>
            <input className="title" aria-label="Title of the board" value={now.title} onChange={(event) => edit({ title: event.target.value }, 'title')} />
          </h1>
          <textarea className="lede" rows={1} aria-label="Description of the board" placeholder="What this board is for" value={now.description} onChange={(event) => edit({ description: event.target.value }, 'description')} />
        </div>
        {current.past.length + current.next.length > 0 && (
          <>
            <button className="btn" disabled={!current.past.length} onClick={() => change(undone(current))}>
              Undo
            </button>
            <button className="btn" disabled={!current.next.length} onClick={() => change(redone(current))}>
              Redo
            </button>
          </>
        )}
        <Menu button="Add" className="btn">
          {(close) => (
            <>
              <button onClick={() => (close(), go(link('explore', '', { case: cases })))}>A chart…</button>
              <button onClick={() => (close(), add({ text: '' }))}>Text</button>
              <button onClick={() => (close(), add({ title: 'Key figures', summary: 'figures' }))}>Key figures</button>
              <button onClick={() => (close(), add({ title: 'What makes the difference', summary: 'differences' }))}>What makes the difference</button>
            </>
          )}
        </Menu>
        <Menu button="⋯" className="btn" name="More for this board">
          {(close) => <button onClick={() => (close(), printPage(document.querySelector('.board-page')!))}>Print, or save as PDF</button>}
        </Menu>
      </div>
      <Filters filters={data.filters} />
      <div className={isPlaceholderData ? 'waiting' : undefined}>
        <Tiles tiles={now.tiles} board={data} name={name} added={added} edit={(tiles, of) => edit({ tiles }, of)} />
      </div>
      {draft && draft.past.length > 0 && <Kept file={boardFile(name)} fits={fits} save={save} keep={keep} discard={() => change(null)} />}
    </div>
  )
}

/** Ctrl+Z and Ctrl+Shift+Z, or as a Mac has them. In a field they are of the letters typed there, as everywhere. */
function useUndo(undo: () => void, redo: () => void) {
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || (event.target as Element).closest('input, textarea')) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      event.preventDefault()
      if (key === 'y' || event.shiftKey) redo()
      else undo()
    }
    document.addEventListener('keydown', press)
    return () => document.removeEventListener('keydown', press)
  })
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
