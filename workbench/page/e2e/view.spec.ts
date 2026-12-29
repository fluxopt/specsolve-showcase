import { expect, test, type APIRequestContext } from '@playwright/test'

import type { Dimension, Entry, How } from '../src/api'
import { moment } from '../src/steps'
import { arranged, asked, CHANNELS, closer, labels, lasting, marks, moved, ranged, settled, stepping, tileOf, viewIn, viewOf, type Scope, type View } from '../src/view'
import { params } from '../src/place'

/** The same numbers on every run, so that a failure can be repeated. */
function random(seed: number) {
  return (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * below)
  }
}

/** Where *dim* is in *view*, of all the places there are. */
const placesOf = (view: View, dim: string) => {
  const drawn = [...CHANNELS.filter((one) => view[one] === dim), ...view.sorted.filter((one) => one === dim).map(() => 'x')]
  return [...drawn, ...(dim in view.at ? ['at'] : []), ...(dim in view.over && !drawn.length ? ['over'] : [])]
}
const HOWS: How[] = ['sum', 'mean', 'max', 'min']
const knownIn = ({ entry, cases }: Scope) => [...entry.dims, ...(cases.length > 1 ? ['scenario'] : [])]

/** What is wrong with *view*, each in a sentence. It asserts nothing itself, because it is asked of thousands. */
function faults(view: View, scope: Scope): string[] {
  const said = JSON.stringify(view)
  const known = knownIn(scope)
  const strange = CHANNELS.map((one) => view[one]).filter((dim) => dim !== null && dim !== 'scenario' && !known.includes(dim))
  return [
    ...known.filter((dim) => placesOf(view, dim).length !== 1).map((dim) => `${dim} is not in one place of ${said}`),
    ...strange.map((dim) => `${dim} is no dimension of ${said}`),
    ...Object.entries(view.at).filter(([dim, one]) => !labels(scope, dim).includes(one)).map(([dim, one]) => `${dim} has no label ${one} in ${said}`),
    ...(marks(view, scope).includes(view.mark!) ? [] : [`${view.mark} does not suit ${said}`]),
    ...(JSON.stringify(settled(view, scope)) === said ? [] : [`settling it again changes ${said}`]),
  ]
}

/** Views that moves and addresses of all kinds lead to: what is wrong with them, and each as a tile, in a random order. */
async function wander(request: APIRequestContext): Promise<{ wrong: string[]; tiles: string[] }> {
  const { entries, dimensions } = (await (await request.get('/api/entries')).json()) as { entries: Entry[]; dimensions: Dimension[] }
  const dims = Object.fromEntries(dimensions.map((dim) => [dim.name, dim]))
  const next = random(7)
  const one = <T>(of: readonly T[]) => of[next(of.length)]!
  const tiles = new Set<string>()
  const wrong: string[] = []
  for (const entry of entries.filter(({ scenarios }) => scenarios.length === 0))
    for (const cases of [['base'], ['base', 'carbon_cap']]) {
      const range: Scope['range'] = next(3) ? {} : { hour: ['6', '17'] }
      const scope: Scope = { entry, dims, cases, range, keep: next(2) ? { generator: ['wind', 'gas'], year: ['2030'] } : {} }
      const known = knownIn(scope)
      let view = arranged(scope)
      const look = () => (wrong.push(...faults(view, scope)), tiles.add(JSON.stringify(tileOf(view, scope))))
      look()
      for (let step = 0; step < 30 && known.length; step++) {
        const to = one(['x', 'color', 'facet', 'at', ...HOWS] as const)
        const dim = one(known)
        const together = HOWS.some((how) => how === to)
        if (dim === 'scenario' && together) continue
        const before = view
        view = moved(view, dim, to, scope)
        look()
        const place = together ? 'over' : to
        const others = known.some((other) => other !== dim && !(other in before.over))
        if (others && placesOf(view, dim)[0] !== place) wrong.push(`${dim} did not go to ${to} from ${JSON.stringify(before)}`)
        const mark = one([view.mark, ...marks(view, scope)])
        view = settled(mark === 'duration' ? lasting(view, scope) : { ...view, mark }, scope)
        look()
      }
      const some = [null, 'scenario', 'nonsense', ...Object.keys(dims)]
      const any = () => ({ [one(Object.keys(dims))]: one(['2045', 'winter', 'gas', 'nonsense']) })
      for (let step = 0; step < 30; step++) {
        const [mark, how] = [one([null, 'area', 'line', 'duration', 'bar', 'cells', 'table'] as const), one(HOWS)]
        view = settled({ show: entry.table, mark, x: one(some), color: one(some), facet: one(some), sorted: [one(Object.keys(dims)), one(Object.keys(dims))], at: { ...any(), ...any() }, over: { [one(Object.keys(dims))]: how }, every: { [one(['hour', 'day', 'year'])]: one(['1', '2', '6', 'day', '5']) } }, scope)
        look()
      }
    }
  const shuffled = [...tiles].map((tile) => [next(1e6), tile] as const).sort(([a], [b]) => a - b)
  return { wrong, tiles: shuffled.map(([, tile]) => tile) }
}

test('whatever is moved where, each dimension is in one place, the one it was moved to', async ({ request }) => {
  const { wrong, tiles } = await wander(request)
  expect(tiles.length, 'enough of them to mean something').toBeGreaterThan(500)
  expect(wrong.slice(0, 5)).toEqual([])
})

for (const part of [0, 1, 2])
  test(`the server draws whatever the explorer can ask for, ${part + 1} of 3`, async ({ request }) => {
    const { tiles } = await wander(request)
    for (const tile of tiles.slice(part * 40, part * 40 + 40)) {
      const drawn = await (await request.post('/api/tile', { data: { tile: JSON.parse(tile) } })).json()
      expect(drawn.problem ?? drawn.problems, `the server refuses ${tile}`).toBeUndefined()
    }
  })

const DIMS: Record<string, Dimension> = {
  year: { name: 'year', kind: 'number', swept: true, description: '', labels: [2030, 2045], stands: null },
  generator: { name: 'generator', kind: 'text', swept: false, description: '', labels: ['solar', 'wind', 'gas'], stands: null },
  hour: { name: 'hour', kind: 'number', swept: false, description: '', labels: Array.from({ length: 24 }, (_, at) => at), stands: null },
  snapshot: { name: 'snapshot', kind: 'time', swept: false, description: '', labels: Array.from({ length: 8760 }, (_, at) => new Date(Date.UTC(2030, 0, 1, at)).toISOString().slice(0, 19)), stands: 'hours' },
  bus: { name: 'bus', kind: 'text', swept: false, description: '', labels: Array.from({ length: 30 }, (_, at) => `region ${at}`), stands: null },
}
const entryOf = (table: string, dims: string[], how: How | null = 'sum') =>
  ({ table, dims, description: '', tex: null, uses: [], file: null, text: null, scenarios: [], unit: null, usual: how ? Object.fromEntries(dims.map((dim) => [dim, { how, why: '' }])) : {} }) as Entry
const P: Scope = { entry: entryOf('primal.p', ['year', 'hour', 'generator']), dims: DIMS, cases: ['base', 'other'], keep: {}, range: {} }

test('a quantity is first drawn over its longest scale, stacked by technology, a panel a case', () => {
  expect(arranged(P)).toEqual({ show: 'primal.p', mark: 'area', x: 'hour', color: 'generator', facet: 'scenario', sorted: [], at: { year: '2045' }, over: {}, every: {} })
})

test('a price is first drawn with a line a case', () => {
  const view = arranged({ ...P, entry: entryOf('dual.balance', ['year', 'hour'], 'mean') })
  expect([view.mark, view.x, view.color, view.facet]).toEqual(['line', 'hour', 'scenario', null])
})

test('what was on a channel takes the place that is left', () => {
  const swapped = moved(arranged(P), 'scenario', 'color', P)
  expect([swapped.color, swapped.facet], 'they change places').toEqual(['scenario', 'generator'])
  const held = moved(arranged(P), 'year', 'facet', P)
  expect([held.facet, held.at], 'year was held, so now the cases are').toEqual(['year', { scenario: 'base' }])
})

test('to hold what runs across puts something else there', () => {
  const alone = { ...P, entry: entryOf('expression.emissions', ['year']) }
  const held = moved(arranged(alone), 'year', 'at', alone)
  expect([held.x, held.at], 'a bar a case').toEqual(['scenario', { year: '2045' }])
})

test('cases side by side are never stacked, because they do not add up', () => {
  const view = settled({ ...arranged(P), mark: 'bar', x: 'year', color: 'scenario', facet: 'generator' }, P)
  expect(tileOf(view, P).mark).toBe('grouped')
  expect(marks(view, P)).not.toContain('area')
})

test('a view comes back from its address, and from the tile that a board has of it', () => {
  const kept = { keep: { generator: ['wind', 'gas'] }, range: { hour: ['6', '17'] as [string, string] } }
  const stepped = settled({ ...arranged(P), every: { hour: '6' }, over: { hour: 'max' } }, P)
  for (const change of [arranged(P), moved(arranged(P), 'hour', 'sum', P), settled({ ...arranged(P), mark: 'cells' }, P), settled(lasting({ ...arranged(P), sorted: [] }, P), P), stepped]) {
    const back = viewIn(params(asked(change, kept, P.cases)))
    expect(back).toEqual({ view: change, kept })
    const scope = { ...P, ...kept }
    const tile = viewOf(tileOf(change, scope), [])
    expect(settled({ ...tile.view, show: change.show }, scope)).toEqual(change)
    expect([tile.cases, tile.kept]).toEqual([P.cases, kept])
  }
})

const YEAR: Scope = { ...P, entry: entryOf('primal.p', ['snapshot', 'bus', 'generator']) }
const every = (view: View, scope: Scope) => tileOf(view, scope).every

test('a year of hours is first drawn by the day, with its regions added up', () => {
  const view = arranged(YEAR)
  expect([view.x, view.color, view.facet, view.over, view.at]).toEqual(['snapshot', 'generator', 'scenario', { bus: 'sum' }, {}])
  expect(every(view, YEAR)).toEqual({ snapshot: 'day' })
  expect(every(settled({ ...view, mark: 'bar' }, YEAR), YEAR), 'bars need more room').toEqual({ snapshot: 'week' })
})

test('what the maths does not say how to put together is held', () => {
  const scope = { ...YEAR, entry: entryOf('source.avail', ['snapshot', 'bus', 'generator'], null) }
  expect([arranged(scope).at, arranged(scope).over]).toEqual([{ bus: 'region 0' }, {}])
})

test('the steps get longer with everything else that is drawn, so that the server can draw them all', () => {
  const cases = Array.from({ length: 20 }, (_, at) => `case ${at}`)
  const scope = { ...YEAR, entry: entryOf('primal.p', ['snapshot', 'bus']), cases }
  const view = settled({ ...arranged(scope), x: 'snapshot', color: 'bus', facet: 'scenario' }, scope)
  expect(every(view, scope), '600 lines of 12 points').toEqual({ snapshot: 'month' })
  expect(every(settled({ ...view, every: { snapshot: '1' } }, scope), scope), 'five million points are not asked for').toEqual({ snapshot: 'month' })
})

for (const [step, first, last, from, to] of [
  ['day', '2030-06-01T00:00:00', '2030-06-07T00:00:00', '2030-06-01', '2030-06-07'],
  ['week', '2030-06-03T00:00:00', '2030-06-10T00:00:00', '2030-06-03', '2030-06-16'],
  ['month', '2030-01-01T00:00:00', '2030-02-01T00:00:00', '2030-01-01', '2030-02-28'],
  ['quarter', '2030-04-01T00:00:00', '2030-07-01T00:00:00', '2030-04-01', '2030-09-30'],
  ['week', '2029-12-31T00:00:00', '2030-01-07T00:00:00', '2030-01-01', '2030-01-13'],
  ['week', '2030-12-23T00:00:00', '2030-12-30T00:00:00', '2030-12-23', '2030-12-31'],
  ['1', '2030-06-01T05:00:00', '2030-06-01T21:00:00', '2030-06-01T05:00:00', '2030-06-01T21:00:00'],
] as const)
  test(`a closer look from ${first.slice(0, 10)} has the last ${step} whole`, () => {
    const scope = step === '1' ? { ...YEAR, range: { snapshot: ['2030-06-01', '2030-06-03'] as [string, string] } } : YEAR
    const view = settled({ ...arranged(scope), every: { snapshot: step } }, scope)
    expect(stepping(view, scope, 'snapshot').on?.every ?? '1', 'the step that is looked at').toBe(step)
    const [next, kept] = closer(view, scope, 'snapshot', first, last)
    expect(kept.range).toEqual({ snapshot: [from, to] })
    expect(next.every, 'the finest that fits the part').toEqual({})
  })

const DAYS: Scope = {
  ...P,
  entry: entryOf('dual.balance', ['year', 'day', 'hour'], 'mean'),
  dims: { ...DIMS, day: { name: 'day', kind: 'text', swept: false, description: '', labels: ['winter', 'spring', 'summer'], stands: 'weight' } },
}
test('a duration curve is of all the time there is, and of one solve', () => {
  const view = settled(lasting(arranged(DAYS), DAYS), DAYS)
  expect([view.x, view.sorted, view.at], 'the days were held, and are sorted with their hours').toEqual(['hour', ['day'], { year: '2045' }])
  expect(tileOf(view, DAYS)).toMatchObject({ mark: 'line', duration: ['hour', 'day'], x: null, color: 'scenario', every: {} })
  const panels = settled({ ...arranged(DAYS), x: 'hour', color: 'day', facet: 'scenario' }, DAYS)
  expect(settled(lasting(panels, DAYS), DAYS), 'and so are the days that had a line each').toMatchObject({ sorted: ['day'], color: null, facet: 'scenario' })
  const averaged = moved(arranged(DAYS), 'day', 'mean', DAYS)
  expect(settled(lasting(averaged, DAYS), DAYS), 'but not where they were put together').toMatchObject({ sorted: [], over: { day: 'mean' } })
  const line = settled({ ...view, mark: 'line' }, DAYS)
  expect([line.sorted, line.at], 'as a line it has one day at a time again').toEqual([[], { year: '2045', day: 'winter' }])
})

test('a dimension is put beside what is sorted, or taken out of it', () => {
  const start = settled(lasting(arranged(DAYS), DAYS), DAYS)
  const coloured = moved(start, 'day', 'color', DAYS)
  expect([coloured.sorted, coloured.x, coloured.color]).toEqual([[], 'hour', 'day'])
  expect(moved(coloured, 'day', 'x', DAYS).sorted, 'and back').toEqual(['day'])
  const alone = moved(start, 'hour', 'mean', DAYS)
  expect([alone.x, alone.sorted, alone.over], 'the days are left to be sorted').toEqual(['day', [], { hour: 'mean' }])
})

test('what does not last is not sorted', () => {
  expect(marks(arranged(YEAR), YEAR)).toContain('duration')
  const across = settled({ ...arranged(YEAR), x: 'bus', color: null }, YEAR)
  expect(marks(across, YEAR), 'a region is no stretch of time').not.toContain('duration')
  expect(marks(settled({ ...arranged(P), x: 'year' }, P), P), 'and no more is a solve').not.toContain('duration')
  const long = settled({ ...lasting(arranged(YEAR), YEAR), sorted: ['bus'] }, YEAR)
  expect([long.sorted, every(long, YEAR)], 'a long scale is sorted hour by hour, and not in steps').toEqual([[], {}])
})

test('a range that is all of it is none', () => {
  expect(ranged(YEAR, 'snapshot', '2030-01-01', '2030-12-31').range).toEqual({})
  expect(ranged(YEAR, 'snapshot', '2030-01-01', '2030-12-30').range).toEqual({ snapshot: ['2030-01-01', '2030-12-30'] })
  expect(ranged(YEAR, 'snapshot', '2031-01-01', '2031-02-01').range, 'and so is one that nothing is in').toEqual({})
})

test('peaks do not stack, because they are at other times', () => {
  const view = settled({ ...arranged(YEAR), mark: 'area', every: { snapshot: 'day' }, over: { bus: 'sum', snapshot: 'max' } }, YEAR)
  expect(view.mark).toBe('line')
})

test('a scale has the steps that are longer than from one label to the next, and a sweep has none', () => {
  const view = arranged(YEAR)
  expect(stepping(view, YEAR, 'snapshot').of.map((step) => step.every), 'an hour is a label').toEqual(['day', 'week', 'month', 'quarter'])
  const many = { ...P, dims: { ...DIMS, year: { ...DIMS.year!, labels: Array.from({ length: 30 }, (_, at) => 2020 + at) } } }
  expect(stepping(arranged(many), many, 'year').of, 'each year is a solve of its own').toEqual([])
})

test('a scale that is drawn label by label has nothing to put together', () => {
  expect(settled({ ...arranged(P), over: { hour: 'max' } }, P).over).toEqual({})
})

test('a range of numbers is written as numbers', () => {
  const scope: Scope = { ...P, range: { hour: ['6', '17'] } }
  expect(tileOf(arranged(scope), scope).range).toEqual({ hour: [6, 17] })
})

test('a time without a zone is the time that is written', () => {
  expect([moment('2030-06-01T05:00:00'), moment('2030-06-01')]).toEqual([Date.UTC(2030, 5, 1, 5), Date.UTC(2030, 5, 1)])
})
