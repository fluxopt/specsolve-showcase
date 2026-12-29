/** Where the tiles of a board are: from what its file says to the grid on screen, and back once one of them was moved. */
import { moveElement, verticalCompactor, type LayoutItem } from 'react-grid-layout/core'

import type { Tile } from './api'

export const COLUMNS = 12
/** The height of a row and the gap between two, in pixels. */
export const [ROW, GAP] = [6, 14]
/** How many rows a tile has until it is known what is in it, and a chart that is drawn once has at least. */
export const ROWS = 18
const [NARROWEST, LOWEST] = [2, 4]

/** What has to be known of a tile to place it. */
export interface Boxed {
  id: string
  tile: Pick<Tile, 'place' | 'facet' | 'mark'>
}
export type Box = Pick<LayoutItem, 'i' | 'x' | 'y' | 'w' | 'h'>

/** The rows that so many pixels take, with the gap under them. */
export const rowsFor = (pixels: number) => Math.ceil((pixels + GAP) / (ROW + GAP))
export const pixelsOf = (rows: number) => rows * (ROW + GAP) - GAP

/** Half of the board, or all of it for a table and for what is drawn once per label. */
const usual = ({ facet, mark }: Boxed['tile']) => (facet !== null || mark === 'table' ? COLUMNS : COLUMNS / 2)
/** Beside the tile before, which ends at column *end*, where there is room. */
const flowing = (end: number, width: number) => (end + width <= COLUMNS ? end : 0)

/** Each tile as far up as the ones before it let it go, *needs* being how many rows each has where its file does not say. */
export function laid(tiles: Boxed[], needs: Record<string, number>): LayoutItem[] {
  const taken = Array<number>(COLUMNS).fill(0)
  let end = 0
  return tiles.map(({ id, tile }) => {
    const { left, width, height } = tile.place
    const w = width ?? usual(tile)
    const x = Math.min(left ?? flowing(end, w), COLUMNS - w)
    const h = height ?? needs[id] ?? ROWS
    const y = Math.max(...taken.slice(x, x + w))
    taken.fill(y + h, x, x + w)
    end = x + w
    return { i: id, x, y, w, h, minW: Math.min(NARROWEST, w), minH: Math.min(LOWEST, h) }
  })
}

const alike = (one: readonly Box[], other: readonly Box[]) => {
  const at = new Map(other.map((box) => [box.i, box]))
  return one.every(({ i, x, y, w, h }) => {
    const box = at.get(i)
    return box?.x === x && box.y === y && box.w === w && box.h === h
  })
}

/**
 * *tiles* as they have to be written for the grid to be *now*, which it is after *moved* was moved or made larger.
 *
 * As little changes as can be: the others keep their order and what they say, unless what they left open has come to mean
 * something else.
 */
export function settled<T extends Boxed>(tiles: T[], now: readonly Box[], moved: string, needs: Record<string, number>): T[] {
  const before = new Map(laid(tiles, needs).map((box) => [box.i, box]))
  const at = new Map(now.map((box) => [box.i, box]))
  const box = ({ id }: T) => at.get(id)!
  const fixed = (one: T): Boxed => ({ id: one.id, tile: { ...one.tile, place: { left: box(one).x, width: box(one).w, height: box(one).h } } })
  const from = tiles.findIndex(({ id }) => id === moved)
  const others = tiles.toSpliced(from, 1)
  const orders = tiles.map((_, to) => to).sort((a, b) => Math.abs(a - from) - Math.abs(b - from)).map((to) => others.toSpliced(to, 0, tiles[from]!))
  const order = orders.find((some) => alike(laid(some.map(fixed), needs), now)) ?? tiles.toSorted((a, b) => box(a).y - box(b).y || box(a).x - box(b).x)
  let end = 0
  return order.map((one) => {
    const { place } = one.tile
    const { x, w, h } = box(one)
    const width = w === (place.width ?? usual(one.tile)) ? place.width : w === usual(one.tile) ? null : w
    const left = x === place.left ? x : x === flowing(end, w) ? null : x
    const height = h === before.get(one.id)!.h ? place.height : h
    end = x + w
    return left === place.left && width === place.width && height === place.height ? one : { ...one, tile: { ...one.tile, place: { left, width, height } } }
  })
}

/** The grid after the tile *id* has gone one step in a direction, or *grows* by one: up and down is past a neighbour. */
export function nudged(boxes: LayoutItem[], id: string, [across, down]: readonly [number, number], grows: boolean): LayoutItem[] {
  const copy = () => boxes.map((box) => ({ ...box }))
  const its = (some: LayoutItem[]) => some.find((box) => box.i === id)!
  if (grows) {
    const next = copy()
    const box = its(next)
    box.w = Math.min(Math.max(box.w + across, box.minW ?? 1), COLUMNS - box.x)
    box.h = Math.max(box.h + down, box.minH ?? 1)
    return verticalCompactor.compact(next, COLUMNS) as LayoutItem[]
  }
  const { x, y, w } = its(boxes)
  if (x + across + w > COLUMNS) return boxes
  const last = Math.max(...boxes.map((box) => box.y + box.h))
  for (let far = 1; across ? far === 1 : y + down * far >= 0 && y + down * far <= last; far++) {
    const some = copy()
    const next = verticalCompactor.compact(moveElement(some, its(some), x + across, y + down * far, true, false, 'vertical', COLUMNS), COLUMNS) as LayoutItem[]
    if (!alike(next, boxes)) return next
  }
  return boxes
}

/** Where a tile is, in words. */
export const spoken = ({ x, y, w, h }: Box) => `columns ${x + 1} to ${x + w}, rows ${y + 1} to ${y + h}`
