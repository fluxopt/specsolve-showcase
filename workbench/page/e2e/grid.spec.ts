import { expect, test } from '@playwright/test'
import { moveElement, verticalCompactor, type LayoutItem } from 'react-grid-layout/core'

import type { Place } from '../src/api'
import { COLUMNS, laid, nudged, ROWS, settled, type Boxed } from '../src/grid'

/** The same numbers on every run, so that a failure can be repeated. */
function random(seed: number) {
  return (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * below)
  }
}
const open: Place = { left: null, width: null, height: null }
const tile = (id: string, place: Partial<Place> = {}, facet: string | null = null): Boxed => ({ id, tile: { mark: 'line', facet, place: { ...open, ...place } } })
const plain = (boxes: LayoutItem[]) => boxes.map(({ i, x, y, w, h }) => [i, x, y, w, h]).sort()
const places = (tiles: Boxed[]) => tiles.map((one) => [one.id, one.tile.place] as const)

/** A board of up to nine tiles, some of which say where they are. */
function board(next: (below: number) => number) {
  const tiles = Array.from({ length: 1 + next(9) }, (_, at) => {
    const width = next(3) ? null : 1 + next(COLUMNS)
    const left = next(3) ? null : next(COLUMNS - (width ?? COLUMNS) + 1)
    return tile(`t${at}`, { left, width, height: next(3) ? null : 1 + next(30) }, next(3) ? null : 'year')
  })
  return { tiles, needs: Object.fromEntries(tiles.filter(() => next(2)).map(({ id }) => [id, 1 + next(40)])) }
}
/** What the pointer does to *boxes*, step by step, as the grid does it. */
function dragged(boxes: LayoutItem[], id: string, next: (below: number) => number) {
  let now = boxes.map((box) => ({ ...box }))
  const resizes = next(3) === 0
  for (let step = 0; step < 1 + next(4); step++) {
    const box = now.find((one) => one.i === id)!
    if (resizes) Object.assign(box, { w: 1 + next(COLUMNS - box.x), h: 1 + next(40) })
    else now = moveElement(now, box, next(COLUMNS - box.w + 1), next(80), true, false, 'vertical', COLUMNS)
    now = (verticalCompactor.compact(now, COLUMNS) as LayoutItem[]).map((one) => ({ ...one }))
  }
  return now
}

test('tiles stand beside each other where there is room, and one that is drawn per label takes a row', () => {
  const tiles = [tile('a'), tile('b'), tile('wide', {}, 'year'), tile('c', { width: 4 }), tile('d', { width: 4 }), tile('e', { width: 4, height: 5 }), tile('f')]
  expect(laid(tiles, { wide: 7 }).map(({ x, y, w, h }) => [x, y, w, h])).toEqual([
    [0, 0, 6, ROWS], [6, 0, 6, ROWS], [0, ROWS, 12, 7], [0, ROWS + 7, 4, ROWS], [4, ROWS + 7, 4, ROWS], [8, ROWS + 7, 4, 5], [0, 2 * ROWS + 7, 6, ROWS],
  ]) // prettier-ignore
})

test('a tile that is only told how far to the right it is stays on the board', () => {
  expect(laid([tile('a', { left: 9 })], {}).map(({ x, w }) => [x, w])).toEqual([[6, 6]])
})

test('whatever is dragged where, the file puts it there', () => {
  const next = random(7)
  const wrong: string[] = []
  for (let round = 0; round < 3000; round++) {
    const { tiles, needs } = board(next)
    const { id } = tiles[next(tiles.length)]!
    const now = dragged(laid(tiles, needs), id, next)
    const written = settled(tiles, now, id, needs)
    if (JSON.stringify(plain(laid(written, needs))) !== JSON.stringify(plain(now))) wrong.push(JSON.stringify({ tiles: places(tiles), id, now: plain(now), written: places(written) }))
  }
  expect(wrong.slice(0, 3), `${wrong.length} of 3000 boards come back otherwise`).toEqual([])
})

test('what is put back where it was is not written', () => {
  const next = random(11)
  for (let round = 0; round < 500; round++) {
    const { tiles, needs } = board(next)
    expect(settled(tiles, laid(tiles, needs), tiles[next(tiles.length)]!.id, needs)).toEqual(tiles)
  }
})

test('a change is as small as it can be', () => {
  const tiles = [tile('a'), tile('b'), tile('c'), tile('d')]
  const boxes = laid(tiles, {})
  const change = (id: string, to: Partial<LayoutItem>) => {
    const now = boxes.map((box) => (box.i === id ? { ...box, ...to } : { ...box }))
    return places(settled(tiles, verticalCompactor.compact(now, COLUMNS), id, {}))
  }
  expect(change('d', { h: 9 }), 'a height is the height alone').toEqual([['a', open], ['b', open], ['c', open], ['d', { ...open, height: 9 }]])
  expect(change('b', { w: 4 })).toEqual([['a', open], ['b', { ...open, width: 4 }], ['c', open], ['d', open]])
  const swapped = moveElement(boxes.map((box) => ({ ...box })), { ...boxes[2]! }, 0, 0, true, false, 'vertical', COLUMNS)
  const moved = settled(tiles, verticalCompactor.compact(swapped, COLUMNS), 'c', {})
  expect(moved.filter((one) => one.id !== 'c').map(({ id }) => id), 'the others stay in order').toEqual(['a', 'b', 'd'])
})

test('a tile that is as wide as usual again does not say so', () => {
  const tiles = [tile('a', { width: 4 }), tile('b')]
  const now = laid(tiles, {}).map((box) => (box.i === 'a' ? { ...box, w: 6 } : { ...box, x: 6 }))
  expect(places(settled(tiles, now, 'a', {}))).toEqual([['a', open], ['b', open]])
})

test('the arrow keys bring a tile to the top, to the bottom and to both sides', () => {
  const next = random(3)
  for (let round = 0; round < 300; round++) {
    const { tiles, needs } = board(next)
    const { id } = tiles[next(tiles.length)]!
    let boxes = laid(tiles, needs)
    const its = () => boxes.find((box) => box.i === id)!
    const press = (step: [number, number], until: () => boolean, what: string) => {
      let left = 400
      for (; !until() && left; left--) {
        const now = nudged(boxes, id, step, false)
        if (now === boxes) break
        boxes = now
      }
      expect(left, `${what} comes to an end: ${JSON.stringify(places(tiles))}`).toBeGreaterThan(0)
      expect(until(), `${id} gets to the ${what} of ${JSON.stringify([places(tiles), plain(boxes)])}`).toBe(true)
    }
    press([-1, 0], () => its().x === 0, 'left')
    press([1, 0], () => its().x + its().w === COLUMNS, 'right')
    expect(nudged(boxes, id, [1, 0], false), 'and no further').toBe(boxes)
    press([0, 1], () => boxes.every((box) => box.i === id || box.x + box.w <= its().x || box.x >= its().x + its().w || box.y < its().y), 'bottom')
    press([0, -1], () => its().y === 0, 'top')
  }
})

test('Shift and an arrow make a tile larger and smaller by one, within the board', () => {
  const boxes = laid([tile('a', { width: 2, height: 4 }), tile('b', { width: 10 })], {})
  const size = (some: LayoutItem[]) => some.slice(0, 1).map(({ w, h }) => [w, h])[0]
  expect(size(nudged(boxes, 'a', [1, 0], true))).toEqual([3, 4])
  expect(size(nudged(boxes, 'a', [0, 1], true))).toEqual([2, 5])
  expect(size(nudged(boxes, 'a', [-1, 0], true)), 'it has the least width there is').toEqual([2, 4])
  expect(size(nudged(boxes, 'a', [0, -1], true)), 'and the least height').toEqual([2, 4])
  expect(nudged(boxes, 'b', [1, 0], true).find(({ i }) => i === 'b')!.w, 'it ends at the side of the board').toBe(10)
})
