/** A tile drawn: the one place that decides what a bar, a line, an area or a cell looks like. `map.tsx` has the circles of a map. */
import {
  areaY,
  barX,
  barY,
  cell,
  defineChart,
  dot,
  group,
  lineY,
  ruleX,
  ruleY,
  text,
  type ChartCurve,
  type ChartFocusStrategy,
  type ChartPoint,
  type ChartValue,
  type ConfiguredColorScaleLike,
} from '@tanstack/charts'
import { crosshair } from '@tanstack/charts/crosshair'
import { decorative } from '@tanstack/charts/mark/decorative'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scaleOrdinal } from '@tanstack/charts/scales/ordinal'
import { scalePoint } from '@tanstack/charts/scales/point'
import { scaleUtc } from '@tanstack/charts/scales/time'
import { tooltip } from '@tanstack/charts/tooltip'
import { createContext, lazy, Suspense, use, useMemo, useRef, useState, type PointerEvent } from 'react'

import type { Cell, Drawing, Labels, Row, Table, Tile } from './api'
import { label, quantity, tick } from './format'
import { useSize } from './parts'
import { moment, stepOf } from './steps'

const Places = lazy(() => import('./map'))

const HUES = ['blue', 'orange', 'teal', 'yellow', 'pink', 'green', 'purple', 'red']
const paint = (hue: string | undefined) => (hue ? `var(--${hue})` : 'var(--dim)')

/** The colours that project.yaml gives to labels by name. */
export const Named = createContext<Record<string, Record<string, string>>>({})

/**
 * The colour of each of *every* label of a dimension: its own by name, or the next that is free, in order. It goes by
 * all labels there are, so a filter never repaints one. A ninth label is grey.
 */
export function painted(every: string[], named: Record<string, string> = {}): (label: string) => string {
  const free = HUES.filter((hue) => !Object.values(named).includes(hue))
  const hues = new Map(every.filter((one) => !(one in named)).map((one, at) => [one, free[at]]))
  return (one) => paint(named[one] ?? hues.get(one))
}

/** A colour of the one-hue ramp, *t* from 0 to 1. The stylesheet picks its ends for light and dark. */
export const ramp = (t: number) =>
  t < 0.5
    ? `color-mix(in oklab, var(--ramp-high) ${t * 200}%, var(--ramp-low))`
    : `color-mix(in oklab, var(--ramp-top) ${t * 200 - 100}%, var(--ramp-high))`

const distinct = (rows: Row[], column: string | null) => [...new Set(column === null ? [] : rows.map((row) => row[column] ?? null))]
const time = (value: Cell | undefined) => new Date(moment(value))

/** Every *n*th label, so that at most *most* are left to print. */
const thinned = <T,>(labels: T[], most: number) => labels.filter((_, at) => at % Math.ceil(labels.length / most) === 0)

const months = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' })

/** Where the months of a long row of *steps* start, or its years, by the name of each, January being its year. A week is of the month that has most of it, but for the last, whose days the data may not have. */
function calendar(steps: Cell[], every: string | number | undefined): Map<string, string> {
  const day = (one: Cell) => new Date(moment(one) + (every === 'week' && one !== steps.at(-1) ? 3 * 86_400_000 : 0)).toISOString()
  const starts = (length: number) => steps.filter((one, at) => at === 0 || day(one).slice(0, length) !== day(steps[at - 1]!).slice(0, length))
  const [month, year] = [starts(7), starts(4)]
  const name = (one: Cell) => (day(one).slice(5, 7) === '01' || month.length > 24 ? day(one).slice(0, 4) : months.format(new Date(day(one))))
  return new Map(thinned(month.length > 24 ? year : month, 4).map((one) => [String(one), name(one)]))
}

/** Beside the largest number of a chart, one this small is what a solver leaves instead of a zero, and moves no axis. */
const NOISE = 1e-6

/** How many names fit along bars or down cells. Of more, the largest are drawn, and the table has the rest. */
const NAMES = 40

/** What every panel of one tile shares, so that a height or a shade means the same in each. */
export interface Frame {
  tile: Tile
  columns: Table['columns']
  /** The column drawn as length, height or colour. */
  value: string
  /** The column it is drawn along. */
  along: string
  sideways: boolean
  /** The labels along the axis, in order. */
  steps: Cell[]
  /** How many names there are, where only the largest of them are drawn. */
  of: number | null
  /** The labels down the side of cells, in order. */
  down: Cell[]
  low: number
  high: number
  /** How many numbers, or how many bars of several, the axis of the tile leaves out in part. */
  beyond: number
  /** The labels of the colour that the rows have, in order. */
  kinds: Cell[]
  /** The colour of one of them, by its place among all there are. */
  colour: (kind: string) => string
  /** What the length of a duration curve is in, or the dimensions whose labels it counts. */
  lasting: string
  /** Whether the numbers of a map are prices or shares, which have a shade and no size. */
  rate: boolean
  /** The radius of the largest circle on a map, in pixels, which leaves the others some room, whichever of them a filter keeps. */
  widest: number
}

/** *tile* with every channel named: the value of an entry is the height of its chart, or the colour of its cells. */
const drawn = (tile: Tile): Tile =>
  tile.show === null ? tile
  : tile.mark === 'cells' ? { ...tile, color: 'value' }
  : { ...tile, y: 'value', x: tile.duration ? 'duration' : tile.x } // prettier-ignore

/** A line that goes up or down at one place, and is level up to the next: a number holds for as long as it lasts. */
const LEVEL: ChartCurve = { line: (points) => points.map(([x, y], at) => (at === 0 ? `M${x},${y}` : `V${y}H${x}`)).join(''), area: () => '' }

/**
 * Of each curve the number that holds at the pointer: that of the first point which is no shorter. The shortest is first,
 * because the chart says the same until the first of them is another, and that is the one that the pointer passes next.
 */
const holding: ChartFocusStrategy<Row, number, number> = {
  resolve: (points, { x }) => {
    const last = points.reduce((most, point) => Math.max(most, point.x), 0)
    return heldAt(points, Math.min(x, last)).toSorted((a, b) => a.x - b.x)
  },
  group: (points, { point }) => [point, ...heldAt(points, point.x).filter((one) => one.group !== point.group)],
  navigation: (points) => points.filter((point) => point.xValue > 0).toSorted((a, b) => a.x - b.x),
}
function heldAt(points: readonly ChartPoint<Row, number, number>[], x: number) {
  const held = new Map<Point['group'], ChartPoint<Row, number, number>>()
  for (const point of points) if (point.xValue > 0 && point.x >= x && point.x < (held.get(point.group)?.x ?? Infinity)) held.set(point.group, point)
  return [...held.values()]
}

const isBar = (tile: Tile) => tile.mark === 'bar' || tile.mark === 'grouped'

/** The column a chart draws as length, height or colour: a bar lies on its side where `y` is no number. */
const measure = (tile: Tile, columns: Table['columns']) =>
  tile.mark === 'cells' ? tile.color! : isBar(tile) && columns[tile.y!] !== 'number' ? tile.x! : tile.y!

/** The names of *column*, the one that comes to the most first. */
function largest(rows: Row[], column: string, value: string): Cell[] {
  const sizes = new Map<Cell, number>()
  for (const row of rows) sizes.set(row[column] ?? null, (sizes.get(row[column] ?? null) ?? 0) + Math.abs(row[value] as number))
  return [...sizes].sort(([, a], [, b]) => b - a).map(([name]) => name)
}

/** Where the numbers start and end: as the tile says, and where it leaves an end open, as the rows have it, if that is on the right side of the other. */
function ends({ axis }: Tile, low: number, high: number): [number, number] {
  const [from, to] = axis ?? [null, null]
  return [from ?? (to === null || low < to ? low : to - Math.abs(to || 1)), to ?? (from === null || high > from ? high : from + Math.abs(from || 1))]
}

function framed(tile: Tile, { columns, lasting, rate = false }: Charted['table'], every: Row[], labels: Labels, named: Record<string, string> | undefined): { frame: Frame; rows: Row[] } {
  const sideways = isBar(tile) && columns[tile.y!] !== 'number'
  const value = measure(tile, columns)
  const along = sideways ? tile.y! : tile.x!
  const names = tile.mark === 'cells' ? tile.y! : along
  const sized = isBar(tile) || tile.mark === 'cells' ? largest(every, names, value) : []
  const crowded = columns[names] === 'text' && sized.length > NAMES
  const listed = crowded || tile.order === 'size' ? sized.slice(0, crowded ? NAMES : undefined) : null
  const rows = crowded ? every.filter((row) => listed!.includes(row[names] ?? null)) : every
  const totals = new Map<string, number>()
  for (const row of rows) {
    const amount = row[value] as number
    const stacked = tile.mark === 'bar' || tile.mark === 'area' || (tile.mark === 'map' && !rate)
    const bar = stacked ? `${row[along]}|${tile.facet && row[tile.facet]}|${amount < 0}` : String(totals.size)
    totals.set(bar, (totals.get(bar) ?? 0) + amount)
  }
  const zero = rate ? [] : [0]
  const [least, most] = [Math.min(...zero, ...totals.values()), Math.max(...zero, ...totals.values())]
  const noise = Math.max(most, -least) * NOISE
  const [low, high] = ends(tile, Math.abs(least) < noise ? 0 : least, Math.abs(most) < noise ? 0 : most)
  const coloured = tile.color !== null && tile.mark !== 'cells'
  const kinds = coloured ? (labels[tile.color!] ?? distinct(every, tile.color)).map(String) : []
  const frame = {
    tile,
    columns,
    value,
    along,
    sideways,
    steps: listed && names === along ? listed : sideways && along !== 'scenario' ? distinct(rows, along) : ordered(rows, along, labels),
    of: crowded ? sized.length : null,
    down: tile.mark !== 'cells' ? [] : (listed ?? ordered(rows, tile.y!, labels)),
    low,
    high,
    beyond: [...totals.values()].filter((amount) => amount < low - noise || amount > high + noise).length,
    kinds: coloured ? ordered(rows, tile.color!, labels) : [],
    colour: coloured ? painted(kinds, named) : () => paint('blue'),
    lasting: lasting || (tile.duration ?? []).join(' × '),
    rate,
    widest: Math.min(26, Math.max(8, 78 / Math.sqrt((labels[along] ?? distinct(rows, along)).length))),
  }
  return { frame, rows }
}

/** The labels of *column* that *rows* have, in the order the server gave, which it gives for all but a number or a time. */
function ordered(rows: Row[], column: string, labels: Labels): Cell[] {
  const present = distinct(rows, column)
  const inOrder = (a: Cell, b: Cell) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1)
  return labels[column]?.filter((one) => present.includes(one)) ?? present.sort(inOrder)
}

type Point = ChartPoint<Row, ChartValue, ChartValue>

function define(frame: Frame, rows: Row[], plot: Plot) {
  const { tile, columns, value, along, sideways, steps, down, kinds, low, high } = frame
  const amount = (row: Row) => row[value] as number
  const step = (row: Row) => String(row[along])
  const called = tile.show?.split('.').at(-1) ?? value
  const series = (row: Row) => (tile.color === null ? value : String(row[tile.color]))
  const key = (row: Row) => `${step(row)}|${tile.mark === 'cells' ? row[tile.y!] : series(row)}`
  const names = kinds.map(String)
  const stacked = tile.mark === 'bar' || tile.mark === 'area'
  const side = tile.mark === 'grouped' ? { layout: group({ scale: scaleBand<string>().domain(names).padding(0.06) }) } : {}
  const round = (stack: boolean) => ({ end: 4, ...(stack && { stack: 'outer' as const }) })

  const titled = (shown: Row[]) => {
    if (tile.duration) return `for ${tick(Math.min(...shown.map((row) => row.duration as number)))} ${frame.lasting}, at least`
    return tile.mark === 'cells' ? `${heading(tile.x!, shown[0]!, tile)}, ${heading(tile.y!, shown[0]!, tile)}` : heading(along, shown[0]!, tile)
  }
  const content = (points: readonly Point[]) => {
    const shown = [...new Set(points.map((point) => point.datum))]
    const said = (some: number) => `${quantity(some + 0)} ${tile.unit}`.trimEnd()
    const together = stacked && shown.length > 1 ? [{ label: 'together', value: said(shown.reduce((sum, row) => sum + amount(row), 0)) }] : []
    return {
      title: titled(shown),
      rows: [
        ...shown.map((datum) => ({
          label: tile.mark === 'cells' || tile.color === null ? called : label(datum[tile.color], stepOf(tile, tile.color)),
          value: said(amount(datum)),
          color: tile.mark === 'cells' ? ramp(share(frame, amount(datum))) : frame.colour(series(datum)),
        })),
        ...together,
      ],
    }
  }
  const common = {
    color: {
      scale: scaleOrdinal<string, string>()
        .domain(tile.color === null ? [value] : names)
        .range(tile.color === null ? [paint('blue')] : names.map(frame.colour)),
    },
    tooltip: { use: tooltip, content },
    svgAnimation: { duration: 250, easing: 'ease-in-out' as const },
    clip: frame.beyond > 0,
  }
  const band = (labels: Cell[], most: number, column = along) => {
    const every = stepOf(tile, column)
    const starts = columns[column] === 'time' && labels.length > 40 ? calendar(labels, every) : null
    return {
      scale: scaleBand<string>()
        .domain(labels.map(String))
        .padding(tile.mark === 'cells' ? 0 : 0.25),
      axis: { ticks: { values: starts ? [...starts.keys()] : thinned(labels.map(String), every === '.hour' ? 8 : most), format: (one: string) => starts?.get(one) ?? label(one, every) } },
    }
  }
  const baseline = { stroke: 'var(--field)' }
  const gap = { stroke: 'var(--bg)', strokeWidth: 2 }
  const axis = { label: tile.unit || (tile.show === null ? value : undefined), ticks: { format: tick } }

  /** The axis of the number, out to a round one but for an end that the tile sets. */
  const amounts = (from: number, to: number) => {
    const [first, last] = scaleLinear().domain([from, to]).nice(5).domain() as [number, number]
    const scale = scaleLinear().domain(tile.axis ? [tile.axis[0] ?? first, tile.axis[1] ?? last] : [from, to])
    return { scale, nice: tile.axis === null, grid: true, axis }
  }

  if (tile.mark === 'cells')
    return defineChart({
      marks: [cell(rows, { x: step, y: (row) => String(row[tile.y!]), color: amount, key, inset: steps.length > 40 || stepOf(tile, tile.y!) === '.hour' ? 0 : 1 })],
      scales: { x: band(steps, 12), y: band(down, 40, tile.y!) },
      ...common,
      color: { scale: shades(frame) },
    })

  if (sideways) {
    const single = tile.color === null
    const apart = tile.mark === 'grouped'
    const top = high * (single && (tile.axis?.[1] ?? null) === null ? 1.18 : 1)
    const bars = barX(rows, { x: amount, y: step, color: series, z: series, key, ...gap, maxThickness: 24, radius: round(!apart), ...side })
    const tips = decorative(text(single ? rows : [], { x: amount, y: step, text: (row) => quantity(amount(row)), anchor: 'start', dx: 6, fill: 'var(--ink)', fontSize: 12 }))
    return defineChart({
      marks: [bars, tips, ruleX([0], baseline)],
      scales: { x: amounts(low, top), y: band(steps, 40) },
      focus: 'group-y',
      ...common,
    })
  }

  const y = amounts(low, high)
  if (isBar(tile))
    return defineChart({
      marks: [barY(rows, { x: step, y: amount, color: series, z: series, key, ...gap, maxThickness: 40, radius: round(tile.mark === 'bar'), ...side }), ruleY([0], baseline)],
      scales: { x: band(steps, 12), y },
      focus: 'group-x',
      ...common,
    })

  /** A plot that cuts what is beyond it would cut the dots at its sides in half. */
  const dotted = tile.mark === 'line' && (steps.length === 1 || (steps.length <= 12 && frame.beyond === 0))
  const lines = <X extends string | number | Date>(position: (row: Row) => X) => [
    areaY(tile.mark === 'area' ? rows : [], { x: position, y: amount, color: series, key, fillOpacity: 0.9, stroke: 'var(--bg)', strokeWidth: steps.length > 100 ? 0.5 : 1.5 }),
    lineY(tile.mark === 'line' ? rows : [], { x: position, y: amount, color: series, key, strokeWidth: 2 }),
    dot(dotted ? rows : [], { x: position, y: amount, color: series, key, r: 4, ...gap }),
  ]
  const probe = { id: 'plot', resolve: ({ chart }: { chart: Plot }) => ((plot.x = chart.x), (plot.width = chart.width), {}) }
  const rest = { focus: 'group-x', maxFocusDistance: Number.POSITIVE_INFINITY, controls: [probe], ...common } as const
  const guides = [ruleY([0], baseline), crosshair({ x: { label: false }, y: false })]
  if (tile.duration) {
    const starts = rows.filter((row, at) => at === 0 || series(row) !== series(rows[at - 1]!)).map((row) => ({ ...row, duration: 0 }))
    const curves = lineY([...starts, ...rows], { x: (row) => row.duration as number, y: amount, color: series, z: series, key, strokeWidth: 2, curve: LEVEL })
    const x = { scale: scaleLinear, axis: { label: frame.lasting, ticks: { spacing: 70, format: tick } } }
    return defineChart({ marks: [curves, ...guides], scales: { x, y }, ...rest, focus: holding })
  }
  if (columns[along] === 'time')
    return defineChart({ marks: [...lines((row) => time(row[along])), ...guides], scales: { x: { scale: scaleUtc, axis: { ticks: { spacing: 60 } } }, y }, ...rest })
  if (columns[along] === 'number') {
    const x = { scale: scaleLinear, axis: { ticks: { values: thinned(steps as number[], 8), format: (one: number) => label(one, stepOf(tile, along)) } } }
    return defineChart({ marks: [...lines((row) => row[along] as number), ...guides], scales: { x, y }, ...rest })
  }
  return defineChart({ marks: [...lines(step), ...guides], scales: { x: { scale: scalePoint<string>().domain(steps.map(String)) }, y }, ...rest })
}

/** Where *amount* stands between the lowest and the highest of its tile, from 0 to 1. */
export const share = ({ low, high }: Pick<Frame, 'low' | 'high'>, amount: number) => (high === low ? 0 : Math.min(Math.max((amount - low) / (high - low), 0), 1))

/** How large *amount* is beside the largest of its tile, from 0 to 1: the area of its circle on a map. */
const sizeOf = ({ low, high }: Pick<Frame, 'low' | 'high'>) => Math.max(high, -low)
export const shareOf = (frame: Pick<Frame, 'low' | 'high'>, amount: number) => Math.abs(amount) / (sizeOf(frame) || 1)

/** The ramp as a colour scale, which the library takes as one because it can be copied. */
const shades = (frame: Frame): ConfiguredColorScaleLike<number, string> =>
  Object.assign((amount: number) => ramp(share(frame, amount)), {
    copy: () => shades(frame),
    domain: () => [frame.low, frame.high],
    range: () => [ramp(0), ramp(1)],
  })

/** A label with the name of its column where the label is a bare number, as `year 2045`, `winter` and `14:00`. */
export const heading = (column: string, row: Row, tile?: Tile) => {
  const step = tile && stepOf(tile, column)
  return (typeof row[column] === 'number' && step !== '.hour' ? `${column} ` : '') + label(row[column], step)
}

/** How high a row of cells is, and how low it may be: an hour of the day needs no name of its own to be read. */
const rowOf = (tile: Tile) => (stepOf(tile, tile.y!) === '.hour' ? [12, 6] : [34, 20]) as [number, number]

/** Where a chart has its plot, which it says as it is drawn. */
interface Plot {
  x: number
  width: number
}

interface Charted {
  tile: Tile
  table: Table & Pick<Drawing, 'lasting' | 'rate' | 'places'>
  labels: Labels
  height?: number
  /** Whether it takes the height that its box has, and how low the box may be: as it *wants* to be, or the *least* that can be read. */
  fills?: 'wanted' | 'least'
  /** What a click on a label of the legend does; a legend that nothing follows from is text. */
  pick?: (label: string) => void
  /** What a drag over a scale does, given the first and the last step under it. */
  zoom?: (first: Cell, last: Cell) => void
}

/** A tile's rows as its chart: one panel, or one per label of `facet`, every panel on the same scale. */
export function TileChart({ tile: given, table, labels, height: tall, fills, pick, zoom }: Charted) {
  const named = use(Named)
  const drawing = useMemo(() => {
    const tile = drawn(given)
    const finite = table.rows.filter((row) => typeof row[measure(tile, table.columns)] === 'number')
    const { frame, rows } = framed(tile, table, finite, labels, named[tile.color ?? ''])
    const sorted = sort(rows, frame)
    const panels = tile.facet === null ? [null] : ordered(rows, tile.facet, labels)
    return {
      frame,
      left: table.rows.length - finite.length,
      map: tile.mark === 'map' ? placed(frame, rows, table.places ?? {}, labels) : null,
      panels: panels.map((panel) => {
        const plot: Plot = { x: 0, width: 0 }
        const some = tile.facet === null ? sorted : sorted.filter((row) => row[tile.facet!] === panel)
        return { panel, plot, some, definition: tile.mark === 'map' ? null : define(frame, some, plot) }
      }),
    }
  }, [given, table, labels, named])
  const { frame, map, panels, left } = drawing
  const { tile } = frame
  if (table.rows.length === 0) return <p className="note">There is no row for this selection.</p>
  if (left === table.rows.length) return <p className="note">None of the {left} rows has a finite number to draw. The table has them.</p>
  if (map?.nowhere.length === frame.steps.length) return <p className="note">No {tile.x} of this selection has a place in places/{tile.x}.sql. The table has the numbers.</p>
  const titled = (panel: Cell) => (panel === null ? tile.title : `${tile.title}, ${label(panel, stepOf(tile, tile.facet!))}`)
  return (
    <>
      {tile.mark === 'cells' || frame.rate ? <Ramp frame={frame} /> : tile.color !== null ? <Legend frame={frame} pick={pick} /> : null}
      {map && !frame.rate && <Sizes frame={frame} />}
      <Panels frame={frame} count={panels.length} tall={tall} fills={fills}>
        {(height) =>
          panels.map(({ panel, plot, some, definition }) => (
            <figure key={String(panel)} className={tile.mark === 'cells' || tile.mark === 'map' ? tile.mark : undefined}>
              {panel !== null && <figcaption>{heading(tile.facet!, { [tile.facet!]: panel }, tile)}</figcaption>}
              {definition ? (
                <Zoom frame={frame} plot={plot} zoom={zoom}>
                  <Chart definition={definition} height={height} ariaLabel={titled(panel)} />
                </Zoom>
              ) : (
                <Suspense fallback={<div style={{ height }} />}>
                  <Places frame={frame} rows={some} places={table.places!} around={map!.around} height={height} title={titled(panel)} />
                </Suspense>
              )}
            </figure>
          ))
        }
      </Panels>
      {frame.of !== null && <p className="note">The {NAMES} largest of {frame.of} are drawn. The table has them all.</p>}
      {frame.beyond > 0 && (
        <p className="note mind">
          {frame.beyond} {frame.beyond === 1 ? 'number is' : 'numbers are'} beyond the {tile.mark === 'cells' ? 'colours' : 'axis'}. The table has all of them.
        </p>
      )}
      {map && map.nowhere.length > 0 && (
        <p className="note mind">
          {listing(map.nowhere)} {map.nowhere.length === 1 ? 'has' : 'have'} no place in places/{tile.x}.sql, and {map.nowhere.length === 1 ? 'is' : 'are'} in the table alone.
        </p>
      )}
      {map && map.below > 0 && (
        <p className="note mind">
          {map.below} {map.below === 1 ? 'number is' : 'numbers are'} below zero, which no part of a pie can be. The table has {map.below === 1 ? 'it' : 'them'}.
        </p>
      )}
      {left > 0 && <p className="note">{left} rows have no finite number, and are in the table alone.</p>}
    </>
  )
}

/** Where a map looks, and what of *rows* it cannot draw: labels without a place, and in a pie a number below zero. */
function placed({ tile, value, along, steps }: Frame, rows: Row[], places: Record<string, [number, number]>, labels: Labels) {
  return {
    around: (labels[along] ?? steps).flatMap((one) => (places[String(one)] ? [places[String(one)]!] : [])),
    nowhere: steps.filter((one) => !(String(one) in places)).map((one) => label(one)),
    below: tile.color === null ? 0 : rows.filter((row) => (row[value] as number) < 0).length,
  }
}

/** *names* in a sentence, the first few by name. */
const listing = (names: string[]) => (names.length > 5 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} others` : names.join(', ').replace(/, ([^,]*)$/, ' and $1'))

/** The least width of a panel, the height of its name and the gap under it, in pixels. The stylesheet has the last two too. */
const [SLIM, NAME, BELOW] = [190, 22, 10]

interface Paneled {
  frame: Frame
  count: number
  tall?: number
  fills?: 'wanted' | 'least'
  /** The panels, each with a chart so many pixels high. */
  children: (height: number) => React.ReactNode
}
/** Up to three panels beside each other, as many as there is room for. */
function Panels({ frame, count, tall, fills, children }: Paneled) {
  const [box, size] = useSize<HTMLDivElement>()
  const across = size ? Math.max(1, Math.min(count, 3, Math.floor(size[0] / SLIM))) : 1
  const down = Math.ceil(count / across)
  const name = frame.tile.facet === null ? 0 : NAME
  const wanted = fills === 'least' ? leastOf(frame) : heightOf(frame, count, tall)
  const all = down * (wanted + name + BELOW) - BELOW
  const height = fills && size ? Math.floor((Math.max(size[1], all) + BELOW) / down) - BELOW - name : wanted
  return (
    <div ref={box} className={fills ? 'panels fills' : 'panels'} style={{ '--n': across, minHeight: fills && all } as React.CSSProperties}>
      {size && children(height)}
    </div>
  )
}

/** A chart over a scale, of which a drag takes a stretch. Touch has the dates under the chart for that. */
function Zoom({ frame: { steps, columns, along, tile }, plot, zoom, children }: { frame: Frame; plot: Plot; zoom?: Charted['zoom']; children: React.ReactNode }) {
  const [drag, setDrag] = useState<[number, number] | null>(null)
  const box = useRef<HTMLDivElement>(null)
  if (!zoom || tile.duration || !['line', 'area'].includes(tile.mark) || columns[along] === 'text' || steps.length < 3) return children
  const at = (event: PointerEvent) => Math.min(Math.max(event.clientX - box.current!.getBoundingClientRect().left, plot.x), plot.x + plot.width)
  const place = (one: Cell) => (columns[along] === 'time' ? moment(one) : Number(one))
  const [first, last] = [place(steps[0]!), place(steps.at(-1)!)]
  const down = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return
    event.preventDefault()
    box.current!.setPointerCapture(event.pointerId)
    setDrag([at(event), at(event)])
  }
  const up = () => {
    setDrag(null)
    if (!drag || Math.abs(drag[1] - drag[0]) < 6) return
    const [from, to] = drag.toSorted((a, b) => a - b).map((x) => first + ((x - plot.x) / plot.width) * (last - first)) as [number, number]
    const under = steps.filter((one) => place(one) >= from && place(one) <= to)
    if (under.length > 1) zoom(under[0]!, under.at(-1)!)
  }
  return (
    <div ref={box} className="zoom" onPointerDown={down} onPointerMove={(event) => drag && setDrag([drag[0], at(event)])} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
      {children}
      {drag && <i style={{ left: Math.min(...drag), width: Math.abs(drag[1] - drag[0]) }} />}
    </div>
  )
}

/** By series and then along the axis: a line runs in the order of its rows, and a stack piles up in it. */
function sort(rows: Row[], { tile, along, steps, kinds }: Frame): Row[] {
  const step = new Map(steps.map((one, at) => [one, at]))
  const kind = new Map(kinds.map((one, at) => [one, at]))
  const place = (row: Row) => (kind.get(row[tile.color ?? ''] ?? null) ?? 0) * steps.length + (step.get(row[along] ?? null) ?? 0)
  return rows.map((row) => [place(row), row] as const).sort((a, b) => a[0] - b[0]).map(([, row]) => row)
}

function heightOf({ tile, sideways, steps, down, kinds }: Frame, panels: number, tall = 280): number {
  if (sideways) {
    const least = tile.mark === 'grouped' ? Math.max(34, kinds.length * 20) : 34
    return 48 + steps.length * Math.max(least, Math.min(60, (tall - 48) / steps.length))
  }
  if (tile.mark === 'cells') return 48 + down.length * rowOf(tile)[0]
  if (tile.mark === 'map') return Math.max(tall, panels > 1 ? 320 : 400)
  return panels > 1 ? Math.min(tall, panels > 3 ? 190 : 240) : tall
}

/** The lowest that a chart can still be read at. */
function leastOf({ tile, sideways, steps, down, kinds }: Frame): number {
  if (sideways) return 48 + steps.length * (tile.mark === 'grouped' ? Math.max(20, kinds.length * 10) : 20)
  return tile.mark === 'cells' ? 48 + down.length * rowOf(tile)[1] : tile.mark === 'map' ? 180 : 110
}

/** Which colour is which. The labels that no colour is left for come last, after one grey mark for them all. */
function Legend({ frame: { tile, kinds, colour }, pick }: { frame: Frame; pick?: (label: string) => void }) {
  const isGrey = (kind: Cell) => colour(String(kind)) === paint(undefined)
  const greys = kinds.filter(isGrey)
  return (
    <ul className="legend" aria-label={tile.color!}>
      {[...kinds.filter((kind) => !isGrey(kind)), ...greys].map((kind) => {
        const swatch = (!isGrey(kind) || kind === greys[0]) && (
          <span className={tile.mark === 'line' ? 'dot line' : 'dot'} style={{ background: colour(String(kind)) }} />
        )
        return (
          <li key={String(kind)}>
            {pick ? (
              <button title={`Show ${label(kind, stepOf(tile, tile.color!))} alone, or all again`} onClick={() => pick(String(kind))}>
                {swatch}
                {label(kind, stepOf(tile, tile.color!))}
              </button>
            ) : (
              <span>
                {swatch}
                {label(kind, stepOf(tile, tile.color!))}
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** The largest round number there is a circle for, and a tenth of it, as large as they are on the map. */
function Sizes({ frame }: { frame: Frame }) {
  const most = sizeOf(frame)
  if (most === 0) return null
  const ten = 10 ** Math.floor(Math.log10(most))
  const round = [5, 2, 1].find((one) => one * ten <= most)! * ten
  const across = (amount: number) => 2 * frame.widest * Math.sqrt(shareOf(frame, amount))
  const signed = frame.tile.color === null && frame.low < 0
  return (
    <div className="scale sizes">
      {[round / 10, round].map((one) => (
        <span key={one}>
          <b style={{ width: across(one), height: across(one) }} />
          {tick(one)} {frame.tile.unit}
        </span>
      ))}
      {signed &&
        ['blue', 'orange'].map((hue) => (
          <span key={hue}>
            <span className="dot" style={{ background: paint(hue) }} />
            {hue === 'blue' ? 'above' : 'below'} zero
          </span>
        ))}
    </div>
  )
}

function Ramp({ frame }: { frame: Frame }) {
  return (
    <div className="scale">
      {quantity(frame.low)}
      <i />
      {quantity(frame.high)} {frame.tile.unit}
    </div>
  )
}
