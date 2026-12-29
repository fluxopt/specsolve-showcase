/** A tile drawn: the one place that decides what a bar, a line, an area or a cell looks like. */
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
import { createContext, use, useMemo } from 'react'

import type { Cell, Labels, Row, Table, Tile } from './api'
import { label, quantity, tick } from './format'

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
const ramp = (t: number) =>
  t < 0.5
    ? `color-mix(in oklab, var(--ramp-high) ${t * 200}%, var(--ramp-low))`
    : `color-mix(in oklab, var(--ramp-top) ${t * 200 - 100}%, var(--ramp-high))`

const distinct = (rows: Row[], column: string | null) => [...new Set(column === null ? [] : rows.map((row) => row[column] ?? null))]
const time = (value: Cell | undefined) => {
  const written = String(value)
  return new Date(/T[^Z+]*$/.test(written) ? `${written}Z` : written)
}

/** Every *n*th label, so that at most *most* are left to print. */
const thinned = <T,>(labels: T[], most: number) => labels.filter((_, at) => at % Math.ceil(labels.length / most) === 0)

/** Beside the largest number of a chart, one this small is what a solver leaves instead of a zero, and moves no axis. */
const NOISE = 1e-6

/** What every panel of one tile shares, so that a height or a shade means the same in each. */
interface Frame {
  tile: Tile
  columns: Table['columns']
  /** The column drawn as length, height or colour. */
  value: string
  /** The column it is drawn along. */
  along: string
  sideways: boolean
  /** The labels along the axis, in order. */
  steps: Cell[]
  /** The labels down the side of cells, in order. */
  down: Cell[]
  low: number
  high: number
  /** The labels of the colour that the rows have, in order. */
  kinds: Cell[]
  /** The colour of one of them, by its place among all there are. */
  colour: (kind: string) => string
}

/** *tile* with every channel named: the value of an entry is the height of its chart, or the colour of its cells. */
const drawn = (tile: Tile): Tile => (tile.show === null ? tile : tile.mark === 'cells' ? { ...tile, color: 'value' } : { ...tile, y: 'value' })

const isBar = (tile: Tile) => tile.mark === 'bar' || tile.mark === 'grouped'

/** The column a chart draws as length, height or colour: a bar lies on its side where `y` is no number. */
const measure = (tile: Tile, columns: Table['columns']) =>
  tile.mark === 'cells' ? tile.color! : isBar(tile) && columns[tile.y!] !== 'number' ? tile.x! : tile.y!

function framed(tile: Tile, columns: Table['columns'], rows: Row[], labels: Labels, named: Record<string, string> | undefined): Frame {
  const sideways = isBar(tile) && columns[tile.y!] !== 'number'
  const value = measure(tile, columns)
  const along = sideways ? tile.y! : tile.x!
  const totals = new Map<string, number>()
  for (const row of rows) {
    const amount = row[value] as number
    const stacked = tile.mark === 'bar' || tile.mark === 'area'
    const bar = stacked ? `${row[along]}|${tile.facet && row[tile.facet]}|${amount < 0}` : String(totals.size)
    totals.set(bar, (totals.get(bar) ?? 0) + amount)
  }
  const [low, high] = [Math.min(0, ...totals.values()), Math.max(0, ...totals.values())]
  const noise = Math.max(high, -low) * NOISE
  const coloured = tile.color !== null && tile.mark !== 'cells'
  const every = coloured ? (labels[tile.color!] ?? distinct(rows, tile.color)).map(String) : []
  return {
    tile,
    columns,
    value,
    along,
    sideways,
    steps: sideways ? distinct(rows, along) : ordered(rows, along, labels),
    down: tile.mark === 'cells' ? ordered(rows, tile.y!, labels) : [],
    low: -low < noise ? 0 : low,
    high: high < noise ? 0 : high,
    kinds: coloured ? ordered(rows, tile.color!, labels) : [],
    colour: coloured ? painted(every, named) : () => paint('blue'),
  }
}

/** The labels of *column* that *rows* have, in the order the server gave, which it gives for all but a number or a time. */
function ordered(rows: Row[], column: string, labels: Labels): Cell[] {
  const present = distinct(rows, column)
  const inOrder = (a: Cell, b: Cell) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1)
  return labels[column]?.filter((one) => present.includes(one)) ?? present.sort(inOrder)
}

type Point = ChartPoint<Row, ChartValue, ChartValue>

function define(frame: Frame, rows: Row[]) {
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

  const content = (points: readonly Point[]) => {
    const shown = [...new Set(points.map((point) => point.datum))]
    const first = shown[0]!
    const said = (some: number) => `${quantity(some + 0)} ${tile.unit}`.trimEnd()
    const together = stacked && shown.length > 1 ? [{ label: 'together', value: said(shown.reduce((sum, row) => sum + amount(row), 0)) }] : []
    return {
      title: tile.mark === 'cells' ? `${heading(tile.x!, first)}, ${heading(tile.y!, first)}` : heading(along, first),
      rows: [
        ...shown.map((datum) => ({
          label: tile.mark === 'cells' || tile.color === null ? called : label(datum[tile.color]),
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
  }
  const band = (labels: Cell[], most: number) => ({
    scale: scaleBand<string>()
      .domain(labels.map(String))
      .padding(tile.mark === 'cells' ? 0 : 0.25),
    axis: { ticks: { values: thinned(labels.map(String), most), format: (one: string) => label(one) } },
  })
  const baseline = { stroke: 'var(--field)' }
  const gap = { stroke: 'var(--bg)', strokeWidth: 2 }
  const axis = { label: tile.unit || (tile.show === null ? value : undefined), ticks: { format: tick } }

  if (tile.mark === 'cells')
    return defineChart({
      marks: [cell(rows, { x: step, y: (row) => String(row[tile.y!]), color: amount, key, inset: 1 })],
      scales: { x: band(steps, 12), y: band(down, 24) },
      ...common,
      color: { scale: shades(frame) },
    })

  if (sideways) {
    const single = tile.color === null
    const apart = tile.mark === 'grouped'
    const top = high * (single ? 1.18 : 1)
    const bars = barX(rows, { x: amount, y: step, color: series, z: series, key, ...gap, maxThickness: 24, radius: round(!apart), ...side })
    const tips = decorative(text(single ? rows : [], { x: amount, y: step, text: (row) => quantity(amount(row)), anchor: 'start', dx: 6, fill: 'var(--ink)', fontSize: 12 }))
    return defineChart({
      marks: [bars, tips, ruleX([0], baseline)],
      scales: { x: { scale: scaleLinear().domain([low, top]), nice: true, grid: true, axis }, y: band(steps, 40) },
      focus: 'group-y',
      ...common,
    })
  }

  const y = { scale: scaleLinear().domain([low, high]), nice: true, grid: true, axis }
  if (isBar(tile))
    return defineChart({
      marks: [barY(rows, { x: step, y: amount, color: series, z: series, key, ...gap, maxThickness: 40, radius: round(tile.mark === 'bar'), ...side }), ruleY([0], baseline)],
      scales: { x: band(steps, 12), y },
      focus: 'group-x',
      ...common,
    })

  const lines = <X extends string | number | Date>(position: (row: Row) => X) => [
    areaY(tile.mark === 'area' ? rows : [], { x: position, y: amount, color: series, key, fillOpacity: 0.9, stroke: 'var(--bg)', strokeWidth: 1.5 }),
    lineY(tile.mark === 'line' ? rows : [], { x: position, y: amount, color: series, key, strokeWidth: 2 }),
    dot(tile.mark === 'line' && steps.length <= 12 ? rows : [], { x: position, y: amount, color: series, key, r: 4, ...gap }),
  ]
  const rest = { focus: 'group-x', maxFocusDistance: Number.POSITIVE_INFINITY, ...common } as const
  const guides = [ruleY([0], baseline), crosshair({ x: { label: false }, y: false })]
  if (columns[along] === 'time')
    return defineChart({ marks: [...lines((row) => time(row[along])), ...guides], scales: { x: { scale: scaleUtc }, y }, ...rest })
  if (columns[along] === 'number') {
    const x = { scale: scaleLinear, axis: { ticks: { values: thinned(steps as number[], 8), format: (one: number) => label(one) } } }
    return defineChart({ marks: [...lines((row) => row[along] as number), ...guides], scales: { x, y }, ...rest })
  }
  return defineChart({ marks: [...lines(step), ...guides], scales: { x: { scale: scalePoint<string>().domain(steps.map(String)) }, y }, ...rest })
}

/** Where *amount* stands between the lowest and the highest of its tile, from 0 to 1. */
const share = ({ low, high }: Frame, amount: number) => (high === low ? 0 : (amount - low) / (high - low))

/** The ramp as a colour scale, which the library takes as one because it can be copied. */
const shades = (frame: Frame): ConfiguredColorScaleLike<number, string> =>
  Object.assign((amount: number) => ramp(share(frame, amount)), {
    copy: () => shades(frame),
    domain: () => [frame.low, frame.high],
    range: () => [ramp(0), ramp(1)],
  })

/** A label with the name of its column where the label is a bare number, as `year 2045` and `winter`. */
export const heading = (column: string, row: Row) => (typeof row[column] === 'number' ? `${column} ${label(row[column])}` : label(row[column]))

interface Charted {
  tile: Tile
  table: Table
  labels: Labels
  height?: number
  /** What a click on a label of the legend does; a legend that nothing follows from is text. */
  pick?: (label: string) => void
}

/** A tile's rows as its chart: one panel, or one per label of `facet`, every panel on the same scale. */
export function TileChart({ tile: given, table, labels, height: tall, pick }: Charted) {
  const named = use(Named)
  const drawing = useMemo(() => {
    const tile = drawn(given)
    const rows = table.rows.filter((row) => typeof row[measure(tile, table.columns)] === 'number')
    const frame = framed(tile, table.columns, rows, labels, named[tile.color ?? ''])
    const sorted = sort(rows, frame)
    const panels = tile.facet === null ? [null] : ordered(rows, tile.facet, labels)
    return {
      frame,
      left: table.rows.length - rows.length,
      panels: panels.map((panel) => ({
        panel,
        definition: define(frame, tile.facet === null ? sorted : sorted.filter((row) => row[tile.facet!] === panel)),
      })),
    }
  }, [given, table, labels, named])
  const { frame, panels, left } = drawing
  const { tile } = frame
  if (table.rows.length === 0) return <p className="note">There is no row for this selection.</p>
  if (left === table.rows.length) return <p className="note">None of the {left} rows has a finite number to draw. The table has them.</p>
  const height = heightOf(frame, panels.length, tall)
  const wide = Math.min(panels.length, 3)
  return (
    <>
      {tile.mark === 'cells' ? <Ramp frame={frame} /> : tile.color !== null ? <Legend frame={frame} pick={pick} /> : null}
      <div className="panels" style={{ '--n': wide } as React.CSSProperties}>
        {panels.map(({ panel, definition }) => (
          <figure key={String(panel)}>
            {panel !== null && <figcaption>{heading(tile.facet!, { [tile.facet!]: panel })}</figcaption>}
            <Chart definition={definition} height={height} ariaLabel={panel === null ? tile.title : `${tile.title}, ${label(panel)}`} />
          </figure>
        ))}
      </div>
      {left > 0 && <p className="note">{left} rows have no finite number, and are in the table alone.</p>}
    </>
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
  if (sideways) return 48 + steps.length * (tile.mark === 'grouped' ? Math.max(34, kinds.length * 20) : 34)
  if (tile.mark === 'cells') return 48 + down.length * 34
  return panels > 1 ? Math.min(tall, panels > 3 ? 190 : 240) : tall
}

function Legend({ frame: { tile, kinds, colour }, pick }: { frame: Frame; pick?: (label: string) => void }) {
  return (
    <ul className="legend" aria-label={tile.color!}>
      {kinds.map((kind) => {
        const swatch = <span className={tile.mark === 'line' ? 'dot line' : 'dot'} style={{ background: colour(String(kind)) }} />
        return (
          <li key={String(kind)}>
            {pick ? (
              <button title={`Show ${label(kind)} alone, or all again`} onClick={() => pick(String(kind))}>
                {swatch}
                {label(kind)}
              </button>
            ) : (
              <span>
                {swatch}
                {label(kind)}
              </span>
            )}
          </li>
        )
      })}
    </ul>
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
