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

export type Mark = 'table' | 'bar' | 'line' | 'area' | 'cells'
export interface Tile {
  title: string
  view: string
  mark: Mark
  x: string | null
  y: string | null
  color: string | null
  facet: string | null
  unit: string
  description: string
}
export type Labels = Record<string, Cell[]>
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
  tiles: (Tile & ({ problem: string } | Table))[]
}

export interface Comparison {
  runs: [string, string]
  levers: Record<string, [Value, Value]>
  spec: string[]
  sources: Record<string, (Table & { height: number }) | null>
  objective: Table
}
export interface Model {
  markdown: string
  yaml: string
  tables: Record<string, string[]>
  inputs: { name: string; description: string; file: string | null; text: string | null }[]
}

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

const post = (body: unknown): RequestInit => ({
  method: 'POST',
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

export const useDashboard = (name: string, chosen: URLSearchParams) =>
  useQuery({
    queryKey: ['dashboard', name, chosen.toString()],
    queryFn: () => call<Dashboard>(`dashboards/${encodeURIComponent(name)}?${chosen}`),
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

export const useInput = (scenario: string, name: string) =>
  useQuery({
    queryKey: ['inputs', scenario, name],
    queryFn: () => call<Table & { height: number }>(`inputs/${encodeURIComponent(scenario)}/${encodeURIComponent(name)}`),
    enabled: name !== '',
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
