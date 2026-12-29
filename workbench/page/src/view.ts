/**
 * What the explorer draws, and the rules that keep it drawable.
 *
 * A view puts each dimension of an entry, and the scenario, in one place: across, in colour, one panel each, held at a
 * label, or added up. `settled` repairs any other arrangement, so a click, a link and a drag need no rule of their own.
 */
import type { Cell, Dimension, Entry, Filter, Tile } from './api'

export type Drawn = 'area' | 'line' | 'bar' | 'cells' | 'table'
export type Channel = 'x' | 'color' | 'facet'
export type How = 'sum' | 'mean'
export const CHANNELS: Channel[] = ['x', 'color', 'facet']

export interface View {
  show: string
  mark: Drawn | null
  x: string | null
  color: string | null
  facet: string | null
  at: Record<string, string>
  over: Record<string, How>
}

/** All that a view stands in: the entry and its dimensions, the cases that are ticked, and the labels that are kept. */
export interface Scope {
  entry: Entry
  dims: Record<string, Dimension>
  cases: string[]
  keep: Record<string, string[]>
}

const SCENARIO = 'scenario'
const COLOURS = 8
const PANELS = 4
/** Bars get too thin to read above this many. */
const BARS = 12

export const kindOf = (entry: Entry) => entry.table.split('.')[0]!
export const nameOf = (table: string) => table.split('.').at(-1)!

/** The entry that *show* names, looked up as a query looks up a name without its schema. */
export const named = (entries: Entry[], show: string) =>
  [show, `primal.${show}`, `expression.${show}`, `source.${show}`].map((table) => entries.find((one) => one.table === table)).find(Boolean)

export function labels({ dims, cases, keep }: Scope, dim: string): string[] {
  if (dim === SCENARIO) return cases
  const every = (dims[dim]?.labels ?? []).map(String)
  const kept = every.filter((one) => keep[dim]?.includes(one))
  return kept.length ? kept : every
}

const isOrdered = ({ dims }: Scope, dim: string | null) => dim !== null && dim in dims && dims[dim]!.kind !== 'text'

/** Whether what colour tells apart adds up: technologies do, and scenarios, prices and inputs do not. */
export const stacks = (view: View, { entry }: Scope) =>
  view.color !== null && view.color !== SCENARIO && ['primal', 'expression'].includes(kindOf(entry))

/** The marks that say something true of *view*. */
export function marks(view: View, scope: Scope): Drawn[] {
  const ordered = isOrdered(scope, view.x)
  return [
    ...(ordered && stacks(view, scope) ? (['area'] as const) : []),
    ...(ordered ? (['line'] as const) : []),
    'bar',
    ...(view.color ? (['cells'] as const) : []),
    'table',
  ]
}

/** The label to hold *dim* at when nobody has said: a sweep's last, which all the others led to, or the first. */
const usual = (scope: Scope, dim: string) => (scope.dims[dim]?.swept ? labels(scope, dim).at(-1) : labels(scope, dim)[0]) ?? ''

/** *show* as it is drawn before anyone has said how: along its longest scale, a technology in colour, a panel a case. */
export function arranged(scope: Scope): View {
  const free = new Set(scope.entry.dims)
  const take = (one: string | undefined) => (one !== undefined && free.delete(one) ? one : null)
  const size = (dim: string) => labels(scope, dim).length
  const longest = (some: string[]) => some.toSorted((a, b) => size(b) - size(a))[0]
  const text = () => [...free].filter((dim) => !isOrdered(scope, dim))
  const compared = scope.cases.length > 1

  const x = take(longest([...free].filter((dim) => isOrdered(scope, dim) && size(dim) > 1)) ?? longest([...free]))
  let cases = x === null ? false : compared
  const scenario = () => (cases ? ((cases = false), SCENARIO) : null)
  const colour = () => take(text().filter((dim) => size(dim) <= COLOURS).at(-1))
  const color = kindOf(scope.entry) === 'dual' ? (scenario() ?? colour()) : (colour() ?? scenario())
  const facet = scenario() ?? take(text().filter((dim) => size(dim) > 1 && size(dim) <= PANELS).at(-1))
  return settled({ show: scope.entry.table, mark: null, x: x ?? SCENARIO, color, facet, at: {}, over: {} }, scope)
}

/**
 * *view* with every dimension of its entry in one place, every label one there is, and a mark that fits.
 *
 * Something has to run across. *just* is what was moved a moment ago, which is put there only where nothing else can be.
 */
export function settled(view: View, scope: Scope, just: string | null = null): View {
  const { entry, cases } = scope
  const compared = cases.length > 1
  const known = [...entry.dims, ...(compared ? [SCENARIO] : [])]
  const next: View = { ...view, at: {}, over: {} }
  const taken = new Set<string>()
  for (const channel of CHANNELS) {
    const dim = view[channel]
    if (dim === null || !known.includes(dim) || taken.has(dim)) next[channel] = null
    else taken.add(dim)
  }
  for (const dim of entry.dims) if (!taken.has(dim) && view.over[dim]) next.over[dim] = view.over[dim]
  const held = (dim: string) => {
    const at = view.at[dim]
    next.at[dim] = at !== undefined && labels(scope, dim).includes(at) ? at : dim === SCENARIO ? cases[0]! : usual(scope, dim)
  }
  if (compared && !taken.has(SCENARIO)) {
    if (SCENARIO in view.at) held(SCENARIO)
    else if (next.x === null && entry.dims.length === 0) next.x = SCENARIO
    else if (next.color === null) next.color = SCENARIO
    else next.facet = SCENARIO
  }
  if (next.x === null) {
    const drawn = [next.color, next.facet].filter((dim) => dim !== null && dim !== SCENARIO)
    const free = [...drawn, ...entry.dims.filter((dim) => !next.over[dim] && !drawn.includes(dim))]
    const across = free.find((dim) => dim !== just) ?? (compared ? SCENARIO : free[0]) ?? SCENARIO
    next.x = across
    for (const one of ['color', 'facet'] as const) if (next[one] === across) next[one] = null
    delete next.at[across]
  }
  for (const dim of entry.dims) if (!CHANNELS.some((one) => next[one] === dim) && !next.over[dim]) held(dim)
  const fits = marks(next, scope)
  if (next.mark === null) {
    const long = isOrdered(scope, next.x) && labels(scope, next.x!).length > BARS
    next.mark = long ? fits[0]! : 'bar'
  } else if (!fits.includes(next.mark)) next.mark = next.mark === 'area' && fits.includes('line') ? 'line' : 'bar'
  return next
}

/** *dim* put on a channel, held one label at a time, or added up. What was on the channel takes the place it leaves. */
export function moved(view: View, dim: string, to: Channel | 'at' | How, scope: Scope): View {
  const next: View = { ...view, at: { ...view.at }, over: { ...view.over } }
  const from = CHANNELS.find((one) => view[one] === dim) ?? null
  if (from === to) return view
  delete next.at[dim]
  delete next.over[dim]
  if (from) next[from] = null
  if (to === 'sum' || to === 'mean') next.over[dim] = to
  else if (to === 'at') next.at[dim] = dim === SCENARIO ? scope.cases[0]! : usual(scope, dim)
  else {
    const before = view[to]
    next[to] = dim
    if (from) next[from] = before
    else if (before !== null) next.at[before] = before === SCENARIO ? scope.cases[0]! : usual(scope, before)
  }
  return settled(next, scope, dim)
}

/** *text*, a label from the address, as the number or the text the data has. */
const typed = (scope: Scope, dim: string, text: string): string | number =>
  (scope.dims[dim]?.labels.find((one) => String(one) === text) as string | number | undefined) ?? text

/** *view* as a tile, which is what the server draws and what a dashboard file holds. */
export function tileOf(view: View, scope: Scope, title = nameOf(view.show)): Tile {
  const at: Tile['at'] = {}
  for (const [dim, one] of Object.entries(view.at)) at[dim] = typed(scope, dim, one)
  if (!(SCENARIO in at)) at[SCENARIO] = CHANNELS.some((one) => view[one] === SCENARIO) ? scope.cases : (scope.cases[0] ?? '')
  for (const [dim, some] of Object.entries(scope.keep))
    if (scope.entry.dims.includes(dim) && !(dim in at)) at[dim] = some.map((one) => typed(scope, dim, one))
  const mark = view.mark === 'bar' && view.color !== null && !stacks(view, scope) ? 'grouped' : view.mark!
  const cells = view.mark === 'cells'
  return {
    title, view: null, show: kindOf(scope.entry) === 'dual' ? view.show : nameOf(view.show), mark, x: view.x, y: cells ? view.color : null, color: cells ? null : view.color,
    facet: view.facet, at, over: view.over, unit: '', description: '',
  } // prettier-ignore
}

/** A tile of a board as the explorer has it: the view, and the cases and the labels it is of. */
export function viewOf(tile: Tile, filters: Filter[]): { view: View; cases: string[]; keep: Record<string, string[]> } {
  const cells = tile.mark === 'cells'
  const view: View = {
    show: tile.show!, mark: tile.mark === 'grouped' ? 'bar' : (tile.mark as Drawn), x: tile.x, color: cells ? tile.y : tile.color,
    facet: tile.facet, at: {}, over: tile.over,
  } // prettier-ignore
  const drawn = [view.x, view.color, view.facet]
  const kept: Record<string, Cell[]> = Object.fromEntries(filters.map(({ column, chosen, options }) => [column, chosen.length < options.length ? chosen : []]))
  for (const [dim, some] of Object.entries(tile.at)) kept[dim] = [some].flat()
  const keep: Record<string, string[]> = {}
  for (const [dim, some] of Object.entries(kept)) {
    if (dim === SCENARIO || some.length === 0) continue
    if (some.length === 1 && !drawn.includes(dim)) view.at[dim] = String(some[0])
    else keep[dim] = some.map(String)
  }
  return { view, cases: (kept[SCENARIO] ?? []).map(String), keep }
}

/** *tile* without what a filter of the board decides, so that it follows the filter as the board's other tiles do. */
export function onBoard(tile: Tile, filters: { column: string; pick: 'one' | 'many' }[]): Tile {
  const at = { ...tile.at }
  const drawn = [tile.x, tile.y, tile.color, tile.facet]
  for (const { column, pick } of filters)
    if (column in at && (pick === 'many' ? drawn.includes(column) : [at[column]].flat().length === 1)) delete at[column]
  return { ...tile, at }
}

/** What the address says of a view, and `asked` the other way round. */
export function viewIn(asked: URLSearchParams): { view: View | null; keep: Record<string, string[]> } {
  const group = (name: string) => [...new Set([...asked.keys()].filter((key) => key.startsWith(`${name}.`)))].map((key) => [key.slice(name.length + 1), asked.getAll(key)] as const)
  const keep = Object.fromEntries(group('keep'))
  const show = asked.get('show')
  if (!show) return { view: null, keep }
  const one = (name: string) => Object.fromEntries(group(name).map(([dim, some]) => [dim, some[0]!]))
  const mark = ['area', 'line', 'bar', 'cells', 'table'].find((name) => name === asked.get('mark')) as Drawn | undefined
  const over = Object.fromEntries(Object.entries(one('over')).filter(([, how]) => how === 'sum' || how === 'mean')) as Record<string, How>
  return { view: { show, mark: mark ?? null, x: asked.get('x'), color: asked.get('color'), facet: asked.get('facet'), at: one('at'), over }, keep }
}

export function asked(view: View | null, keep: Record<string, string[]>, cases: string[]): Record<string, string | string[]> {
  const under = (name: string, some: Record<string, string | string[]>) => Object.entries(some).map(([dim, one]) => [`${name}.${dim}`, one] as const)
  const channels = view ? (['show', 'mark', ...CHANNELS] as const).flatMap((key) => (view[key] ? [[key, view[key]] as const] : [])) : []
  return Object.fromEntries([...channels, ...under('at', view?.at ?? {}), ...under('over', view?.over ?? {}), ...under('keep', keep), ['case', cases] as const])
}
