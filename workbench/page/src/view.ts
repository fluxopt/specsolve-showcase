/**
 * What the explorer draws, and the rules that keep it drawable.
 *
 * A view puts each dimension of an entry, and the scenario, in one place: across, in colour, one panel each, held at a
 * label, or put together with a sum or a mean. `settled` repairs any other arrangement, so a click, a link and a drag
 * need no rule of their own. A scale with more labels than a chart has room for is drawn in steps, such as days.
 */
import type { Cell, Dimension, Entry, Filter, How, Tile } from './api'
import { finer, isPart, partsOf, stepsOf, within, type Step } from './steps'

/** A tile that says nothing yet. */
export const BLANK: Tile = {
  title: '', text: null, summary: null, view: null, show: null, mark: 'table', x: null, y: null, color: null, facet: null,
  at: {}, range: {}, every: {}, over: {}, duration: null, axis: null, order: null, unit: '', description: '', place: { left: null, width: null, height: null },
} // prettier-ignore

/** `duration` is the curve of what is sorted, `days` has the hours of a day down and the days across, and `map` has what is across at its places. */
export type Drawn = 'area' | 'line' | 'duration' | 'bar' | 'cells' | 'days' | 'map' | 'table'
export type Channel = 'x' | 'color' | 'facet'
export const CHANNELS: Channel[] = ['x', 'color', 'facet']

export interface View {
  show: string
  mark: Drawn | null
  x: string | null
  color: string | null
  facet: string | null
  /** What a duration curve sorts beside what is across, as the days beside the hours of each. */
  sorted: string[]
  at: Record<string, string>
  /** How a dimension is put together: the whole of one that is not drawn, or each step of one that is. */
  over: Record<string, How>
  /** The step a reader chose for a long scale, `1` being every label, and `.hour` the hours of all days. One that is not here has the finest that fits. */
  every: Record<string, string>
}

/** What is left out of every quantity alike: labels that are not kept, and what is before or after a range. */
export interface Kept {
  keep: Record<string, string[]>
  range: Record<string, [string, string]>
}

/** All that a view stands in: the entry and its dimensions, the cases that are ticked, and the labels that are kept. */
export interface Scope extends Kept {
  entry: Entry
  dims: Record<string, Dimension>
  cases: string[]
}

const SCENARIO = 'scenario'
const ORDER: Drawn[] = ['area', 'line', 'duration', 'bar', 'cells', 'days', 'map', 'table']
const COLOURS = 8
const PANELS = 4
/** How many steps of a scale fit where, by the mark for what runs across. */
const ROOM: Record<Drawn, number> = { area: 800, line: 800, duration: Infinity, cells: 370, days: 370, map: 370, table: 370, bar: 60 }
const DOWN = 60
const APART = 12
/** How many numbers the server draws at most. */
const MOST = 20_000
/** Bars get too thin to read above this many. */
const BARS = 12

export const kindOf = (entry: Entry) => entry.table.split('.')[0]!
export const nameOf = (table: string) => table.split('.').at(-1)!

/** The entry that *show* names, looked up as a query looks up a name without its schema. */
export const named = (entries: Entry[], show: string) =>
  [show, `primal.${show}`, `expression.${show}`, `source.${show}`].map((table) => entries.find((one) => one.table === table)).find(Boolean)

export function labels({ dims, cases, keep, range }: Scope, dim: string): string[] {
  if (dim === SCENARIO) return cases
  const every = dims[dim] ? within(dims[dim], range[dim]) : []
  const kept = keep[dim]?.length ? every.filter((one) => keep[dim]!.includes(one)) : []
  return kept.length ? kept : every
}

const isOrdered = ({ dims }: Scope, dim: string | null) => dim !== null && dim in dims && dims[dim]!.kind !== 'text'

/** Whether a label of *dim* lasts, as an hour does, or a day that stands for many: what is sorted into a duration curve. */
const lasts = (scope: Scope, dim: string | null) => dim !== null && !scope.dims[dim]?.swept && (isOrdered(scope, dim) || Boolean(scope.dims[dim]?.stands))

/** The dimensions that run across: one, or all that a duration curve sorts. */
export const across = (view: View) => [...(view.x === null ? [] : [view.x]), ...view.sorted]

/** *view* as a duration curve of all the time it has: the typical days are sorted with their hours, wherever they were. */
export function lasting(view: View, scope: Scope): View {
  const sorted = scope.entry.dims.filter((dim) => dim !== view.x && !view.over[dim] && lasts(scope, dim))
  const kept = (dim: string | null) => (dim !== null && sorted.includes(dim) ? null : dim)
  return { ...view, mark: 'duration', sorted, color: kept(view.color), facet: kept(view.facet) }
}

/** Whether what colour tells apart adds up: the output of two technologies does, and two scenarios, prices, peaks or means of a day do not. */
export function stacks(view: View, scope: Scope): boolean {
  const { color, over } = view
  if (color === null || scope.entry.usual[color]?.how !== 'sum' || Object.values(over).some((how) => how === 'max' || how === 'min')) return false
  return over[color] === 'sum' || stepping(view, scope, color).on === null
}

/** The dimension of *view* that a map knows the places of: the one across, or else the first of its entry. */
const placed = ({ x }: View, { entry, dims }: Scope) => [x, ...entry.dims].find((dim) => dim !== null && dims[dim]?.placed) ?? null

/**
 * *view* on a map: a circle for each label that has a place, and what colour told apart as its slices if that adds up.
 *
 * What does not gets a panel each, the cases before all else. What is then left is put together, as its maths has it.
 * `settled` has to take off what stands on two channels.
 */
export function mapped(view: View, scope: Scope): View {
  const x = placed(view, scope)
  const beside = [view.facet, view.color]
  const color = view.color === null ? null : (beside.findLast((dim) => stacks({ ...view, color: dim }, scope)) ?? null)
  const left = [...beside, ...across(view)].filter((dim) => dim !== null && dim !== x)
  const facet = left.includes(SCENARIO) ? SCENARIO : (beside.find((dim) => left.includes(dim)) ?? null)
  const over = Object.fromEntries(left.flatMap((dim) => (dim !== facet && scope.entry.usual[dim!] ? [[dim, scope.entry.usual[dim!]!.how]] : [])))
  return { ...view, mark: 'map', x, color, facet, over: { ...view.over, ...over } }
}

/** Whether *dim* is a scale so long that a reader looks at a part of it, or in steps. */
export const isLong = (scope: Scope, dim: string) => isOrdered(scope, dim) && scope.dims[dim]!.labels.length > DOWN

/** Whether *dim* is a time of days that have hours. */
const isDaily = (scope: Scope, dim: string | null) =>
  dim !== null && scope.dims[dim]?.kind === 'time' && !scope.dims[dim].swept && stepsOf('time', labels(scope, dim)).some(({ every }) => every === 'day')

/**
 * The steps a scale can be drawn in, and the one that *view* draws it in: the one chosen, or the finest there is room for.
 *
 * `whole` is whether it can be drawn label by label. Where its hours run down, it cannot, and no step is less than a day.
 */
export function stepping(view: View, scope: Scope, dim: string): { on: Step | null; of: Step[]; room: number; whole: boolean } {
  if (!isOrdered(scope, dim) || scope.dims[dim]!.swept || (view.mark === 'duration' && across(view).includes(dim))) return { on: null, of: [], room: MOST, whole: true }
  const some = labels(scope, dim)
  const whole = view.mark !== 'days' || view.x !== dim
  const steps = stepsOf(scope.dims[dim]!.kind, some).filter(({ every }) => whole || every !== 'hour')
  const of = [...steps, ...partsOf(steps).filter(({ every }) => whole || every !== '.hour')]
  const drawn = (one: string | null) => (one === null || one === dim ? 1 : (stepping(view, scope, one).on?.points ?? labels(scope, one).length) || 1)
  const runs = view.x === dim
  const apart = runs ? drawn(view.color) * drawn(view.facet) * (whole ? 1 : 24) : 1
  const most = runs ? ROOM[view.mark ?? 'line'] / (whole ? 1 : drawn(view.facet)) : view.facet === dim ? APART : view.mark === 'cells' || view.mark === 'table' ? DOWN : COLOURS
  const chosen = view.every[dim]
  const room = Math.floor(MOST / apart)
  if (chosen === '1') return { on: null, of, room, whole }
  const fits = (points: number) => points <= Math.min(most, room)
  const on = of.find((one) => one.every === chosen) ?? (whole && fits(some.length) ? null : (steps.find((one) => fits(one.points)) ?? steps.at(-1) ?? null))
  return { on, of, room, whole }
}

/** The marks that say something true of *view*. */
export function marks(view: View, scope: Scope): Drawn[] {
  const ordered = isOrdered(scope, view.x)
  return [
    ...(ordered && stacks(view, scope) ? (['area'] as const) : []),
    ...(ordered ? (['line'] as const) : []),
    ...(lasts(scope, view.x) ? (['duration'] as const) : []),
    'bar',
    ...(view.color ? (['cells'] as const) : []),
    ...(view.color === null && isDaily(scope, view.x) ? (['days'] as const) : []),
    ...(scope.dims[view.x ?? '']?.placed && (view.color === null || stacks(view, scope)) ? (['map'] as const) : []),
    'table',
  ]
}

/** The marks that a click can draw *view* as: those that say something true of it as it is, or once colour is free. */
export const choices = (view: View, scope: Scope): Drawn[] => {
  const [now, free] = [marks(view, scope), marks({ ...view, color: null }, scope)]
  return ORDER.filter((mark) => now.includes(mark) || (mark === 'days' && free.includes(mark)) || (mark === 'map' && placed(view, scope)))
}

/** *view* drawn as *mark*, which moves what is in its way: hours run down in place of a colour, which gets a panel each. */
export function drawnAs(view: View, mark: Drawn, scope: Scope): View {
  if (mark === 'duration') return settled(lasting(view, scope), scope)
  if (mark === 'map') return settled(mapped(view, scope), scope)
  return settled(mark === 'days' ? { ...view, mark, color: null, facet: view.facet ?? view.color } : { ...view, mark }, scope)
}

/** The label to hold *dim* at when nobody has said: a sweep's last, which all the others led to, or the first. */
const usual = (scope: Scope, dim: string) => (scope.dims[dim]?.swept ? labels(scope, dim).at(-1) : labels(scope, dim)[0]) ?? ''

/** Whether *dim* names things that stand beside each other, so that a total or a mean of them all is a fair first look. */
const isMany = (scope: Scope, dim: string) => !isOrdered(scope, dim) && !scope.dims[dim]?.swept && !scope.dims[dim]?.stands

/**
 * *show* as it is drawn before anyone has said how: along its longest scale, a technology in colour, a panel a case.
 *
 * What is left is put together where its maths says how, or else held at one label.
 */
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
  const over = Object.fromEntries([...free].flatMap((dim) => (isMany(scope, dim) && scope.entry.usual[dim] ? [[dim, scope.entry.usual[dim].how]] : [])))
  return settled({ show: scope.entry.table, mark: null, x: x ?? SCENARIO, color, facet, sorted: [], at: {}, over, every: {} }, scope)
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
  const next: View = { ...view, sorted: [], at: {}, over: {}, every: {} }
  const taken = new Set<string>()
  for (const channel of CHANNELS) {
    const dim = view[channel]
    if (dim === null || !known.includes(dim) || taken.has(dim)) next[channel] = null
    else taken.add(dim)
  }
  if (view.mark === 'duration') next.sorted = [...new Set(view.sorted)].filter((dim) => entry.dims.includes(dim) && !taken.has(dim) && lasts(scope, dim))
  if (next.x === null) next.x = next.sorted.shift() ?? null
  for (const dim of across(next)) taken.add(dim)
  for (const dim of entry.dims) if (!taken.has(dim) && view.over[dim]) next.over[dim] = view.over[dim]
  const held = (dim: string) => {
    const at = view.at[dim]
    next.at[dim] = at !== undefined && labels(scope, dim).includes(at) ? at : dim === SCENARIO ? cases[0]! : usual(scope, dim)
  }
  if (compared && !taken.has(SCENARIO)) {
    if (SCENARIO in view.at) held(SCENARIO)
    else if (next.x === null && entry.dims.length === 0) next.x = SCENARIO
    else if (next.color === null && view.mark !== 'days' && view.mark !== 'map') next.color = SCENARIO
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
  if (next.mark === 'duration' && !lasts(scope, next.x)) [next.mark, next.sorted] = ['line', []]
  for (const dim of entry.dims) if (![next.color, next.facet, ...across(next)].includes(dim) && !next.over[dim]) held(dim)
  const steps = [next.color, next.facet, next.x].filter((dim) => dim !== null)
  for (const dim of steps) if (view.over[dim]) next.over[dim] = view.over[dim]
  const fits = marks(next, scope)
  if (next.mark === null) {
    const long = isOrdered(scope, next.x) && labels(scope, next.x!).length > BARS
    next.mark = long ? fits[0]! : 'bar'
  } else if (!fits.includes(next.mark)) next.mark = next.mark === 'days' && next.color ? 'cells' : next.mark !== 'cells' && fits.includes('line') ? 'line' : 'bar'
  for (const dim of steps) {
    if (!(dim in view.every || dim in view.over)) continue
    const { of, room, whole } = stepping(next, scope, dim)
    const points = view.every[dim] === '1' ? whole && labels(scope, dim).length : of.find(({ every }) => every === view.every[dim])?.points
    if (of.length && points && points <= room) next.every[dim] = view.every[dim]!
    if (!stepping(next, scope, dim).on) delete next.over[dim]
  }
  return next
}

/** *dim* put on a channel, held one label at a time, or added up. What was on the channel takes the place it leaves. */
export function moved(view: View, dim: string, to: Channel | 'at' | How, scope: Scope): View {
  const next: View = { ...view, sorted: view.sorted.filter((one) => one !== dim), at: { ...view.at }, over: { ...view.over }, every: { ...view.every } }
  const from = CHANNELS.find((one) => view[one] === dim) ?? null
  if (from === to) return view
  delete next.at[dim]
  delete next.over[dim]
  if (from) next[from] = null
  if (isHow(to)) next.over[dim] = to
  else if (to === 'x' && view.mark === 'duration' && lasts(scope, dim)) next.sorted.push(dim)
  else if (to === 'at') next.at[dim] = dim === SCENARIO ? scope.cases[0]! : usual(scope, dim)
  else {
    const before = view[to]
    next[to] = dim
    if (from) next[from] = before
    else if (before !== null) next.at[before] = before === SCENARIO ? scope.cases[0]! : usual(scope, before)
  }
  return settled(next, scope, dim)
}

const isHow = (word: string): word is How => ['sum', 'mean', 'max', 'min'].includes(word)

/** *view* looked at closer, from the step that starts at *first* to all of the one that starts at *last*, in the finest steps that fit. */
export function closer(view: View, scope: Scope, dim: string, first: Cell, last: Cell): [View, Kept] {
  const { [dim]: _, ...every } = view.every
  const [from, to] = finer(first, last, stepping(view, scope, dim).on)
  return [{ ...view, every }, ranged(scope, dim, from, to)]
}

/** What is kept, with *dim* from *from* to *to*, or whole where that is all of it. */
export function ranged({ dims, keep, range }: Scope, dim: string, from: string, to: string): Kept {
  const every = within(dims[dim]!, undefined)
  const some = within(dims[dim]!, [from, to])
  const { [dim]: _, ...others } = range
  if (some.length === every.length || some.length === 0) return { keep, range: others }
  const end = (one: string, text: string) => (dims[dim]!.kind === 'time' && one.length === 10 ? text.slice(0, 10) : text)
  return { keep, range: { ...others, [dim]: [end(from, some[0]!), end(to, some.at(-1)!)] } }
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
    if (scope.entry.dims.includes(dim) && !(dim in at) && some.some((one) => labels(scope, dim).includes(one))) at[dim] = labels(scope, dim).map((one) => typed(scope, dim, one))
  const every: Tile['every'] = {}
  const range: Tile['range'] = {}
  const [x, color, facet] = CHANNELS.map((one) => {
    const dim = view[one]
    const step = dim === null ? null : stepping(view, scope, dim).on
    if (step && isPart(step)) return dim + step.every
    if (step) every[dim!] = Number(step.every) || step.every
    return dim
  }) as [string | null, string | null, string | null]
  for (const [dim, ends] of Object.entries(scope.range))
    if (scope.entry.dims.includes(dim) && !(dim in at)) range[dim] = scope.dims[dim]?.kind === 'number' ? [Number(ends[0]), Number(ends[1])] : ends
  const mark = view.mark === 'bar' && view.color !== null && !stacks(view, scope) ? 'grouped' : (view.mark as Exclude<Drawn, 'duration' | 'days'>)
  const [cells, days] = [view.mark === 'cells', view.mark === 'days']
  const sorted = view.mark === 'duration'
  return {
    ...BLANK, title, show: kindOf(scope.entry) === 'dual' ? view.show : nameOf(view.show), mark: sorted ? 'line' : days ? 'cells' : mark, duration: sorted ? across(view) : null, x: sorted ? null : x, y: cells ? color : days ? `${view.x}.hour` : null, color: cells ? null : color,
    facet, at, range, every, over: view.over,
  } // prettier-ignore
}

/** The dimension that a column of a tile is of: itself, or the time that it names a part of. */
const dimOf = (column: string | null) => column?.split('.')[0] ?? null

/** A tile of a board as the explorer has it: the view, and the cases and the labels it is of. */
export function viewOf(tile: Tile, filters: Filter[]): { view: View; cases: string[]; kept: Kept } {
  const days = tile.mark === 'cells' && tile.x !== null && tile.y === `${dimOf(tile.x)}.hour`
  const color = days ? null : tile.mark === 'cells' ? tile.y : tile.color
  const every = Object.fromEntries(Object.entries(tile.every).map(([dim, one]) => [dim, String(one)]))
  for (const column of [tile.x, color, tile.facet]) if (column?.includes('.')) every[dimOf(column)!] = column.slice(column.indexOf('.'))
  const view: View = {
    show: tile.show!, mark: tile.duration ? 'duration' : days ? 'days' : tile.mark === 'grouped' ? 'bar' : (tile.mark as Drawn), x: tile.duration?.[0] ?? dimOf(tile.x), color: dimOf(color),
    facet: dimOf(tile.facet), sorted: tile.duration?.slice(1) ?? [], at: {}, over: tile.over, every,
  } // prettier-ignore
  const drawn = [...across(view), view.color, view.facet]
  const kept: Record<string, Cell[]> = Object.fromEntries(filters.map(({ column, chosen, options }) => [column, chosen.length < options.length ? chosen : []]))
  for (const [dim, some] of Object.entries(tile.at)) kept[dim] = [some].flat()
  const keep: Record<string, string[]> = {}
  for (const [dim, some] of Object.entries(kept)) {
    if (dim === SCENARIO || some.length === 0) continue
    if (some.length === 1 && !drawn.includes(dim)) view.at[dim] = String(some[0])
    else keep[dim] = some.map(String)
  }
  const range = Object.fromEntries(Object.entries(tile.range).map(([dim, ends]) => [dim, ends.map(String) as [string, string]]))
  return { view, cases: (kept[SCENARIO] ?? []).map(String), kept: { keep, range } }
}

/** *tile* without what a filter of the board decides, so that it follows the filter as the board's other tiles do. */
export function onBoard(tile: Tile, filters: { column: string; pick: 'one' | 'many' }[]): Tile {
  const at = { ...tile.at }
  const drawn = [...[tile.x, tile.y, tile.color, tile.facet].map(dimOf), ...(tile.duration ?? [])]
  for (const { column, pick } of filters)
    if (column in at && (pick === 'many' ? drawn.includes(column) : [at[column]].flat().length === 1)) delete at[column]
  return { ...tile, at }
}

/** What the address says of a view, and `asked` the other way round. */
export function viewIn(asked: URLSearchParams): { view: View | null; kept: Kept } {
  const group = (name: string) => [...new Set([...asked.keys()].filter((key) => key.startsWith(`${name}.`)))].map((key) => [key.slice(name.length + 1), asked.getAll(key)] as const)
  const range = Object.fromEntries(group('range').filter(([, ends]) => ends.length === 2)) as Kept['range']
  const kept = { keep: Object.fromEntries(group('keep')), range }
  const show = asked.get('show')
  if (!show) return { view: null, kept }
  const one = (name: string) => Object.fromEntries(group(name).map(([dim, some]) => [dim, some[0]!]))
  const mark = ORDER.find((name) => name === asked.get('mark'))
  const over = Object.fromEntries(Object.entries(one('over')).filter(([, how]) => isHow(how))) as Record<string, How>
  return { view: { show, mark: mark ?? null, x: asked.get('x'), color: asked.get('color'), facet: asked.get('facet'), sorted: asked.getAll('sorted'), at: one('at'), over, every: one('every') }, kept }
}

export function asked(view: View | null, { keep, range }: Kept, cases: string[]): Record<string, string | string[]> {
  const under = (name: string, some: Record<string, string | string[]>) => Object.entries(some).map(([dim, one]) => [`${name}.${dim}`, one] as const)
  const channels = view ? (['show', 'mark', ...CHANNELS] as const).flatMap((key) => (view[key] ? [[key, view[key]] as const] : [])) : []
  return Object.fromEntries([...channels, ['sorted', view?.sorted ?? []] as const, ...under('at', view?.at ?? {}), ...under('over', view?.over ?? {}), ...under('every', view?.every ?? {}), ...under('keep', keep), ...under('range', range), ['case', cases] as const])
}
