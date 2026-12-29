/** What the server answers, and the hooks that ask it. `serve.py` is the other half of every type here. */
import { keepPreviousData, QueryClient, useMutation, useQuery } from '@tanstack/react-query'

export type Cell = string | number | boolean | null
export type Row = Record<string, Cell>
export type Kind = 'number' | 'time' | 'text'
export interface Table {
  columns: Record<string, Kind>
  rows: Row[]
}

export type Value = string | number | boolean
export interface Lever {
  default: Value
  choices: Value[]
  description: string
}
export interface Project {
  name: string
  levers: Record<string, Lever>
  scenarios: Record<string, { description: string; levers: Record<string, Value>; patches: string[] }>
  views: string[]
  dashboards: Record<string, string>
  /** The colour a label is given by name, by dimension. */
  colors: Record<string, Record<string, string>>
}

export interface Status {
  scenario: string
  run: string | null
  status: string | null
  state: 'current' | 'changed' | 'unsolved' | 'refused'
  problems?: string[]
}
export interface Run {
  run: string
  status: string
  conflict: string | null
  asked: Record<string, { levers: Record<string, Value>; at: string; commit: string | null }>
}
export interface Job {
  id: number
  scenario: string
  levers: Record<string, Value>
  label: string
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  run: string | null
  error: string | null
  submitted: string
  started: string | null
  ended: string | null
}

/** One entry of the spec, by the table a query finds its values in, as `primal.p`. */
export interface Entry {
  table: string
  dims: string[]
  description: string
  tex: string | null
  uses: string[]
  file: string | null
  text: string | null
  scenarios: string[]
}
export interface Dimension {
  name: string
  kind: Kind
  swept: boolean
  description: string
  labels: Cell[]
}

export type Mark = 'table' | 'bar' | 'grouped' | 'line' | 'area' | 'cells'
/** A tile as a dashboard file has it: of a view by its columns, or of an entry, whose value is the number drawn. */
export interface Tile {
  title: string
  view: string | null
  show: string | null
  mark: Mark
  x: string | null
  y: string | null
  color: string | null
  facet: string | null
  at: Record<string, Cell | Cell[]>
  over: Record<string, 'sum' | 'mean'>
  unit: string
  description: string
}
export type Labels = Record<string, Cell[]>
export type Shown = Tile & ({ problem: string } | Table)
export interface Filter {
  column: string
  pick: 'one' | 'many'
  options: Cell[]
  chosen: Cell[]
}
export interface Dashboard {
  title: string
  description: string
  filters: Filter[]
  labels: Labels
  tiles: Shown[]
  /** What the file was when it was read, to say so when it is saved. */
  digest: string
}
export interface Board {
  digest: string | null
  title: string
  description: string
  filters?: Record<string, 'one' | 'many'>
  tiles: { was: number | null; tile: Tile }[]
}

export interface Moved {
  table: string
  share: number
  at: Row
  before: number
  after: number
}

export interface Comparison {
  runs: [string, string]
  levers: Record<string, [Value, Value]>
  spec: string[]
  sources: Record<string, (Table & { height: number }) | null>
  objective: Table
  figures: Table | null
  moved: Moved[]
}
export interface Model {
  markdown: string
  yaml: string
}

export interface Changes {
  commit: string
  branch: boolean
  files: { path: string; state: 'added' | 'changed' | 'removed'; diff: string[]; left: number }[]
  scenarios: { scenario: string; state: 'added' | 'changed' | 'removed'; before: Asking | null; now: Asking | null }[]
}
/** The run that would answer a scenario, and whether it is there, or why there can be none. */
export type Asking = { run: string; solved: boolean } | { problems: string[] }

/** The problems a project folder or a query has, one per line, as the command line would print them. */
export class Refused extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${path}`, init)
  if (response.ok) return (response.status === 204 ? undefined : await response.json()) as T
  const text = await response.text()
  let problems: string[] | undefined
  try {
    problems = (JSON.parse(text) as { problems?: string[] }).problems
  } catch {
    problems = undefined
  }
  throw problems ? new Refused(problems.join('\n')) : new Error(`The server answered ${response.status}: ${text}`)
}

const post = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const client = new QueryClient({
  defaultOptions: { queries: { retry: (n, error) => !(error instanceof Refused) && n < 2 } },
})

export const useProject = () => useQuery({ queryKey: ['project'], queryFn: () => call<Project>('project') })
export const useCheck = () =>
  useQuery({ queryKey: ['check'], queryFn: () => call<{ problem: string; scenarios: string[] }[]>('check') })
export const useStatus = () => useQuery({ queryKey: ['status'], queryFn: () => call<Status[]>('status') })
export const useRuns = () => useQuery({ queryKey: ['runs'], queryFn: () => call<Run[]>('runs') })

export const waiting = (job: Job) => job.state === 'queued' || job.state === 'running'

/** The solves asked for on this server, the last one first, followed while any of them is under way. */
export const useJobs = () =>
  useQuery({
    queryKey: ['jobs'],
    queryFn: () => call<Job[]>('jobs'),
    refetchInterval: (query) => (query.state.data?.some(waiting) ? 500 : false),
  })

export const useEntries = () =>
  useQuery({ queryKey: ['entries'], queryFn: () => call<{ entries: Entry[]; dimensions: Dimension[] }>('entries') })
export const useFigures = () => useQuery({ queryKey: ['figures'], queryFn: () => call<(Table & { note: string }) | null>('figures') })

/** One tile over the runs, with *cases* naming the runs that `scenario` tells apart where it is not every scenario. */
export const useTile = (tile: Tile | null, cases: Record<string, string> | null = null) =>
  useQuery({
    queryKey: ['tile', tile, cases],
    queryFn: () => call<Shown & { labels: Labels }>('tile', post({ tile, cases })),
    enabled: tile !== null,
    placeholderData: keepPreviousData,
  })

export const useChanges = (since: 'HEAD' | 'main') =>
  useQuery({ queryKey: ['changes', since], queryFn: () => call<Changes | null>(`changes?since=${since}`), staleTime: 20_000 })

const dashboard = (name: string, chosen: URLSearchParams) => call<Dashboard>(`dashboards/${encodeURIComponent(name)}?${chosen}`)
const FIELDS = ['title', 'view', 'show', 'mark', 'x', 'y', 'color', 'facet', 'at', 'over', 'unit', 'description'] as const
/** A tile as a file has it, without the rows it came with. */
export const bare = (tile: Tile) => Object.fromEntries(FIELDS.map((field) => [field, tile[field]])) as unknown as Tile

/** Everything that a file or a finished solve may have changed is read again. */
export const refresh = () => client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'jobs' })
/** The same, done once what is *first* on screen is there. The rest asks every scenario again, which takes longer. */
const reread = (first: string) => {
  void client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'jobs' && queryKey[0] !== first })
  return client.invalidateQueries({ queryKey: [first] })
}

export const useSaveBoard = () =>
  useMutation({ mutationFn: ({ name, board }: { name: string; board: Board }) => save(name, board), onSettled: () => reread('dashboard') })
const save = (name: string, board: Board) => call<{ digest: string }>(`dashboards/${name}`, post(board, 'PUT'))

/** What was changed on a board and is not in its file yet: the title, and each tile by its place in the file. */
export interface Draft {
  /** The file that the places are of. */
  digest: string
  title: string
  tiles: { was: number; title: string }[]
}
/** The drafts of this visit, by board. They outlive a look at another tab. */
export const drafts = new Map<string, Draft>()

/** Put a tile on a board that is there, in place of the one *at* or after the last, as the file is now. A draft of the board stays one. */
export const usePin = () =>
  useMutation({
    mutationFn: async ({ name, at, of }: { name: string; at: number | null; of: (board: Dashboard) => Tile }) => {
      const board = await dashboard(name, new URLSearchParams())
      const tiles = board.tiles.map((tile, was) => ({ was, tile: bare(tile) }) as Board['tiles'][number])
      const tile = of(board)
      if (at !== null && tiles[at]) tiles[at] = { was: at, tile }
      else tiles.push({ was: null, tile })
      const { digest } = await save(name, { digest: board.digest, title: board.title, description: board.description, tiles })
      const draft = drafts.get(name)
      if (draft?.digest !== board.digest) return
      const added = tiles.length > board.tiles.length ? [{ was: tiles.length - 1, title: tile.title }] : []
      drafts.set(name, { ...draft, digest, tiles: [...draft.tiles, ...added] })
    },
    onSettled: () => reread('dashboard'),
  })

export const useSaveScenario = () =>
  useMutation({
    mutationFn: ({ name, scenario }: { name: string; scenario: Project['scenarios'][string] }) => call<void>(`scenarios/${name}`, post(scenario, 'PUT')),
    onSuccess: () => reread('project'),
  })

export const useDashboard = (name: string, chosen: URLSearchParams) =>
  useQuery({
    queryKey: ['dashboard', name, chosen.toString()],
    queryFn: () => dashboard(name, chosen),
    enabled: name !== '',
    placeholderData: (before, query) => (query?.queryKey[1] === name ? before : undefined),
  })

export const useCompare = (one: string, other: string) =>
  useQuery({
    queryKey: ['compare', one, other],
    queryFn: () => call<Comparison>(`compare?${new URLSearchParams({ one, other })}`),
    enabled: one !== '' && other !== '',
    placeholderData: keepPreviousData,
  })

export const useModel = (scenario: string) =>
  useQuery({
    queryKey: ['model', scenario],
    queryFn: () => call<Model>(`model/${encodeURIComponent(scenario)}`),
    enabled: scenario !== '',
    placeholderData: keepPreviousData,
  })

export type Answer = Table & { more: boolean; problem: string | null; labels: Labels }
export const useSelect = () =>
  useMutation({ mutationFn: (asked: { sql: string; tile: Tile | null }) => call<Answer>('query', post(asked)) })

export const useSolve = () =>
  useMutation({
    mutationFn: (asked: { scenario: string; levers: Record<string, Value> }[]) =>
      Promise.all(asked.map((one) => call<Job>('jobs', post(one)))),
    onSettled: () => client.invalidateQueries({ queryKey: ['jobs'] }),
  })

export const useCancel = () =>
  useMutation({
    mutationFn: (job: number) => call<void>(`jobs/${job}`, { method: 'DELETE' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['jobs'] }),
  })
