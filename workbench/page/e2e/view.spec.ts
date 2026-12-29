import { expect, test, type APIRequestContext } from '@playwright/test'

import type { Dimension, Entry } from '../src/api'
import { arranged, asked, CHANNELS, labels, marks, moved, settled, tileOf, viewIn, viewOf, type Scope, type View } from '../src/view'
import { params } from '../src/place'

/** The same numbers on every run, so that a failure can be repeated. */
function random(seed: number) {
  return (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * below)
  }
}

/** Where *dim* is in *view*, of all the places there are. */
const placesOf = (view: View, dim: string) => [...CHANNELS.filter((one) => view[one] === dim), ...(dim in view.at ? ['at'] : []), ...(dim in view.over ? ['over'] : [])]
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
      const scope: Scope = { entry, dims, cases, keep: next(2) ? { generator: ['wind', 'gas'], year: ['2030'] } : {} }
      const known = knownIn(scope)
      let view = arranged(scope)
      const look = () => (wrong.push(...faults(view, scope)), tiles.add(JSON.stringify(tileOf(view, scope))))
      look()
      for (let step = 0; step < 30 && known.length; step++) {
        const to = one(['x', 'color', 'facet', 'at', 'sum', 'mean'] as const)
        const dim = one(known)
        if (dim === 'scenario' && (to === 'sum' || to === 'mean')) continue
        const before = view
        view = moved(view, dim, to, scope)
        look()
        const place = to === 'sum' || to === 'mean' ? 'over' : to
        const others = known.some((other) => other !== dim && !(other in before.over))
        if (others && placesOf(view, dim)[0] !== place) wrong.push(`${dim} did not go to ${to} from ${JSON.stringify(before)}`)
        view = settled({ ...view, mark: one([view.mark, ...marks(view, scope)]) }, scope)
        look()
      }
      const some = [null, 'scenario', 'nonsense', ...Object.keys(dims)]
      const any = () => ({ [one(Object.keys(dims))]: one(['2045', 'winter', 'gas', 'nonsense']) })
      for (let step = 0; step < 30; step++) {
        const [mark, how] = [one([null, 'area', 'line', 'bar', 'cells', 'table'] as const), one(['sum', 'mean'] as const)]
        view = settled({ show: entry.table, mark, x: one(some), color: one(some), facet: one(some), at: { ...any(), ...any() }, over: { [one(Object.keys(dims))]: how } }, scope)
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
  year: { name: 'year', kind: 'number', swept: true, description: '', labels: [2030, 2045] },
  generator: { name: 'generator', kind: 'text', swept: false, description: '', labels: ['solar', 'wind', 'gas'] },
  hour: { name: 'hour', kind: 'number', swept: false, description: '', labels: Array.from({ length: 24 }, (_, at) => at) },
}
const entryOf = (table: string, dims: string[]) => ({ table, dims, description: '', tex: null, uses: [], file: null, text: null, scenarios: [] }) as unknown as Entry
const P: Scope = { entry: entryOf('primal.p', ['year', 'hour', 'generator']), dims: DIMS, cases: ['base', 'other'], keep: {} }

test('a quantity is first drawn over its longest scale, stacked by technology, a panel a case', () => {
  expect(arranged(P)).toEqual({ show: 'primal.p', mark: 'area', x: 'hour', color: 'generator', facet: 'scenario', at: { year: '2045' }, over: {} })
})

test('a price is first drawn with a line a case', () => {
  const view = arranged({ ...P, entry: entryOf('dual.balance', ['year', 'hour']) })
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
  for (const change of [arranged(P), moved(arranged(P), 'hour', 'sum', P), settled({ ...arranged(P), mark: 'cells' }, P)]) {
    const back = viewIn(params(asked(change, { generator: ['wind', 'gas'] }, P.cases)))
    expect(back).toEqual({ view: change, keep: { generator: ['wind', 'gas'] } })
    const scope = { ...P, keep: { generator: ['wind', 'gas'] } }
    const tile = viewOf(tileOf(change, scope), [])
    expect(settled({ ...tile.view, show: change.show }, scope)).toEqual(change)
    expect([tile.cases, tile.keep]).toEqual([P.cases, scope.keep])
  }
})
