/** What every part of the page shares: the project, its cases and its model, and what the address says is chosen. */
import { createContext, use, useEffect, useMemo, useRef, type ReactNode } from 'react'

import { refresh, useEntries, useFigures, useJobs, useProject, useRuns, useStatus, waiting } from './api'
import type { Cell, Dimension, Entry, Job, Project, Run, Status, Table } from './api'
import { Problems } from './parts'
import { go, link, said, usePlace, type Place } from './place'
import { arranged, asked, kindOf, named, settled, viewIn, type Kept, type Scope, type View } from './view'

/** A scenario of the project, or one that was tried with other levers. */
export interface Case {
  name: string
  filed: boolean
  status: Status | null
  run: Run | null
  job: Job | null
  /** Its key figures, by their column. */
  figures: Record<string, Cell> | null
}

interface Workspace {
  place: Place
  project: Project
  known: Case[]
  /** The cases that are ticked, all of them with an answer. */
  cases: string[]
  /** Those of them that the reader ticked, and none where the page picked them. */
  chosen: string[]
  setCases: (cases: string[]) => void
  kept: Kept
  /** Keep a part of every quantity, and draw it as the view is, or as *view* has it. */
  setKept: (kept: Kept, view?: View | null) => void
  entries: Entry[]
  dims: Record<string, Dimension>
  /** What the explorer is on, `null` before the model is read or where nothing is solved. */
  scope: Scope | null
  view: View | null
  setView: (view: View, quietly?: boolean) => void
  /** The address of another entry, with the cases and the labels as they are. */
  to: (table: string, cases?: string[]) => string
  figures: (Table & { note: string }) | null
  /** Tick a case once the solve that is asked for has answered it. */
  await: (label: string) => void
}

/** How many cases are on a page before any is ticked. */
const FIRST = { boards: 8, other: 2 }

const Context = createContext<Workspace | null>(null)
export const useWorkspace = () => use(Context)!

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const place = usePlace()
  const project = useProject()
  const entries = useEntries()
  const { data: runs = [] } = useRuns()
  const { data: states } = useStatus()
  const { data: jobs = [] } = useJobs()
  const { data: figures = null } = useFigures()

  const known = useMemo(() => casesOf(project.data, runs, states, jobs, figures), [project.data, runs, states, jobs, figures])
  const answered = known.filter((one) => one.run?.status === 'optimal').map((one) => one.name)
  const wanted = place.asked.getAll('case')
  const chosen = answered.filter((name) => wanted.includes(name))
  const cases = chosen.length ? chosen : answered.slice(0, place.tab === 'boards' ? FIRST.boards : FIRST.other)
  const setCases = (some: string[]) => go(link(place.tab, place.name, said(place.asked, 'case', some)))

  const awaited = useRef(new Set<string>())
  const open = jobs.filter(waiting).length
  const before = useRef(0)
  useEffect(() => {
    if (open < before.current) void refresh()
    before.current = open
  }, [open])
  useEffect(() => {
    const here = [...awaited.current].filter((name) => answered.includes(name))
    if (here.length === 0) return
    for (const name of here) awaited.current.delete(name)
    if (!['explore', 'boards'].includes(place.tab)) return
    setCases([...new Set([...cases, ...here])])
  })

  if (project.error) return <Failed error={project.error} />
  if (entries.error) return <Failed error={entries.error} />
  if (!project.data || !entries.data) return <main className="alone note">Reading the project…</main>

  const dims = Object.fromEntries(entries.data.dimensions.map((dim) => [dim.name, dim]))
  const wants = viewIn(place.asked)
  const entry = wants.view ? named(entries.data.entries, wants.view.show) : richest(entries.data.entries)
  const scope = entry && cases.length ? { entry, dims, cases, ...wants.kept } : null
  const view = scope && viewed(wants.view, scope)
  const show = (next: View | null, kept: Kept, some = chosen, quietly = false) => {
    const from = place.asked.get('from')
    go(link('explore', '', { ...asked(next, kept, some), ...(from && next?.show === view?.show && { from }) }), quietly)
  }
  const workspace: Workspace = {
    place, project: project.data, known, cases, chosen, setCases, entries: entries.data.entries, dims, scope, view, figures,
    kept: wants.kept,
    setKept: (kept, next = view) => show(next, kept),
    setView: (next, quietly) => show(next, wants.kept, chosen, quietly),
    to: (table, some = chosen) =>
      link('explore', '', asked({ show: table, mark: null, x: null, color: null, facet: null, sorted: [], at: view?.at ?? {}, over: {}, every: {} }, wants.kept, some)),
    await: (label) => void awaited.current.add(label),
  } // prettier-ignore
  return <Context value={workspace}>{children}</Context>
}

const Failed = ({ error }: { error: Error }) => (
  <main className="alone">
    <Problems error={error} />
  </main>
)

/** The entry to start on: of the decisions, the one with the most to see. */
const richest = (entries: Entry[]) =>
  entries.filter((one) => kindOf(one) === 'primal').toSorted((a, b) => b.dims.length - a.dims.length)[0] ?? entries[0]

/** The view the address asks for, or the usual one for its entry, held at the labels that were held before. */
function viewed(chosen: View | null, scope: Scope): View {
  if (chosen?.x) return settled({ ...chosen, show: scope.entry.table }, scope)
  const usual = arranged(scope)
  const at = Object.fromEntries(Object.entries(chosen?.at ?? {}).filter(([dim]) => dim in usual.at))
  return settled({ ...usual, at: { ...usual.at, ...at } }, scope)
}

/** The project's scenarios in the order of their files, and after them what was tried, the last one first. */
function casesOf(project: Project | undefined, runs: Run[], states: Status[] | undefined, jobs: Job[], figures: Table | null): Case[] {
  const files = Object.keys(project?.scenarios ?? {})
  const last = new Map<string, { at: string; run: Run }>()
  for (const run of runs)
    for (const [name, { at }] of Object.entries(run.asked)) if (!last.has(name) || last.get(name)!.at < at) last.set(name, { at, run })
  const tried = [...last].filter(([name]) => !files.includes(name)).sort(([, a], [, b]) => b.at.localeCompare(a.at)).map(([name]) => name)
  const asking = jobs.filter((job) => job.state !== 'done' && job.state !== 'cancelled').map((job) => job.label)
  return [...new Set([...files, ...asking, ...tried])].map((name) => {
    const job = jobs.find((one) => one.label === name) ?? null
    return {
      name,
      filed: files.includes(name),
      status: states?.find((one) => one.scenario === name) ?? null,
      run: last.get(name)?.run ?? null,
      job: job && (waiting(job) || job.state === 'failed') ? job : null,
      figures: figures?.rows.find((row) => row.scenario === name) ?? null,
    }
  })
}

/** The names of the key figures: every number of the view that has them. */
export const figuresIn = (table: Table | null) => Object.entries(table?.columns ?? {}).filter(([, kind]) => kind === 'number').map(([name]) => name)
