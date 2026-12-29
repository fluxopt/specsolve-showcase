/** The left side: the cases, and all that the model is made of. A click shows it, a tick compares it. */
import { use, useState } from 'react'

import type { Dimension, Entry } from './api'
import { useCancel, useSolve } from './api'
import { CaseDialog, TryDialog } from './Case'
import { Named, painted } from './chart'
import { label, short } from './format'
import { Mark } from './parts'
import { kindOf, nameOf } from './view'
import { figuresIn, useWorkspace, type Case } from './workspace'

const KINDS = { source: 'Inputs', primal: 'Decisions', expression: 'Results', dual: 'What each constraint costs' }
/** A dimension with more labels than this is a scale, and is cut on the chart. */
const LISTED = 12

/** The tree, cut to what *find* is in. *done* says that something was opened from it. */
export function Tree({ find, done }: { find: string; done: () => void }) {
  const { known, entries, dims, place } = useWorkspace()
  const hit = (...texts: string[]) => texts.some((text) => text.toLowerCase().includes(find.trim().toLowerCase()))
  const cases = known.filter((one) => hit(one.name))
  const groups = Object.entries(KINDS).map(([kind, title]) => [title, entries.filter((one) => kindOf(one) === kind && hit(nameOf(one.table), one.description))] as const)
  const dimensions = Object.values(dims).filter((dim) => hit(dim.name, ...dim.labels.map(String)))
  const none = cases.length + dimensions.length === 0 && groups.every(([, some]) => some.length === 0)
  return (
    <>
      {none && <p className="note">Nothing has that in its name.</p>}
      <Cases cases={cases} all={find === ''} />
      {groups.map(([title, some]) => some.length > 0 && <Entries key={title} title={title} entries={some} done={done} />)}
      {place.tab === 'explore' && dimensions.length > 0 && <Dimensions dimensions={dimensions} />}
    </>
  )
}

function Cases({ cases, all }: { cases: Case[]; all: boolean }) {
  const { cases: ticked, setCases, known } = useWorkspace()
  const answered = known.filter((one) => one.run?.status === 'optimal').map((one) => one.name)
  const [trying, setTrying] = useState(false)
  const filed = cases.filter((one) => one.filed)
  const tried = cases.filter((one) => !one.filed)
  if (cases.length === 0 && !all) return null
  return (
    <section aria-label="Cases">
      <h2>
        Cases
        <span>
          {ticked.length > 1 && <button aria-label="Tick one case" onClick={() => setCases(ticked.slice(0, 1))}>One</button>}
          {ticked.length < answered.length && <button aria-label="Tick every case" onClick={() => setCases(answered)}>All</button>}
          <button onClick={() => setTrying(true)}>Try levers</button>
        </span>
      </h2>
      {filed.map((one) => (
        <CaseRow key={one.name} of={one} />
      ))}
      {tried.length > 0 && <h2>Tried</h2>}
      {tried.map((one) => (
        <CaseRow key={one.name} of={one} />
      ))}
      {trying && <TryDialog close={() => setTrying(false)} />}
    </section>
  )
}

function CaseRow({ of }: { of: Case }) {
  const { cases, setCases, figures, project } = useWorkspace()
  const [open, setOpen] = useState(false)
  const cancel = useCancel()
  const [first] = figuresIn(figures)
  const figure = first === undefined ? null : of.figures?.[first]
  const ticked = cases.includes(of.name)
  const answered = of.run?.status === 'optimal'
  const known = [...cases.filter((name) => name !== of.name), ...(ticked ? [] : [of.name])]
  return (
    <div className="row">
      <button className="tick" aria-pressed={ticked} aria-label={`Compare ${of.name}`} disabled={!answered || (ticked && cases.length === 1)} onClick={() => setCases(known)}>
        {ticked ? '✓' : ''}
      </button>
      <button className="item" title={project.scenarios[of.name]?.description || of.name} onClick={() => (answered ? setCases([of.name]) : setOpen(true))}>
        <span className="grow">{of.name}</span>
        <Mark of={of} />
        {typeof figure === 'number' && <small title={first}>{short(figure)}</small>}
      </button>
      {of.job && of.job.state !== 'failed' ? (
        <button className="more" aria-label={`Cancel ${of.name}`} title="Cancel" onClick={() => cancel.mutate(of.job!.id)}>
          ✕
        </button>
      ) : (
        <button className="more" aria-label={`About ${of.name}`} title="What it is, and how it stands" onClick={() => setOpen(true)}>
          ⋯
        </button>
      )}
      {open && <CaseDialog of={of} close={() => setOpen(false)} />}
    </div>
  )
}

function Entries({ title, entries, done }: { title: string; entries: Entry[]; done: () => void }) {
  const { place, view, to } = useWorkspace()
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {entries.map((one) => (
        <a key={one.table} className="item" href={to(one.table)} aria-current={place.tab === 'explore' && view?.show === one.table ? 'page' : undefined} title={one.description} onClick={done}>
          <code>{nameOf(one.table)}</code>
          <small className="grow">{one.description}</small>
        </a>
      ))}
    </section>
  )
}

/** The dimensions, whose labels cut every chart of the explorer at once. */
function Dimensions({ dimensions }: { dimensions: Dimension[] }) {
  const { kept: { keep, range }, setKept, view } = useWorkspace()
  const some = Object.values(keep).some((labels) => labels.length) || Object.keys(range).length > 0
  return (
    <section aria-label="Dimensions">
      <h2>
        Dimensions
        {some && <button onClick={() => setKept({ keep: {}, range: {} })}>Show all</button>}
      </h2>
      {dimensions.map((dim) => {
        const labels = dim.labels.map(String)
        const colour = painted(labels, use(Named)[dim.name])
        const listed = labels.length <= LISTED
        const kept = keep[dim.name] ?? []
        const toggled = (one: string) => (kept.includes(one) ? kept.filter((other) => other !== one) : [...kept, one])
        const pick = (one: string) => setKept({ range, keep: { ...keep, [dim.name]: toggled(one).length === labels.length ? [] : toggled(one) } })
        return (
          <div key={dim.name}>
            <div className="item" title={dim.description}>
              <span className="grow">{dim.name}</span>
              {!listed && <small>{range[dim.name] ? range[dim.name]!.map((one) => label(one)).join(' to ') : `${labels.length.toLocaleString('en')} labels`}</small>}
            </div>
            {listed && (
              <div className="labels">
                {labels.map((one) => (
                  <button key={one} className={kept.length && !kept.includes(one) ? 'item faded' : 'item'} aria-pressed={kept.includes(one)} onClick={() => pick(one)}>
                    {view?.color === dim.name && <span className="dot" style={{ background: colour(one) }} />}
                    <span className="grow">{label(one)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </section>
  )
}

/** Solve every scenario whose files ask something that has no answer yet. */
export function SolveAll() {
  const { known } = useWorkspace()
  const solve = useSolve()
  const open = known.filter((one) => !one.job && (one.status?.state === 'changed' || one.status?.state === 'unsolved')).map((one) => one.name)
  if (open.length === 0) return null
  return (
    <button className="btn go" disabled={solve.isPending} onClick={() => solve.mutate(open.map((scenario) => ({ scenario, levers: {} })))}>
      Solve {open.length === 1 ? open[0] : `${open.length} cases`}
    </button>
  )
}
