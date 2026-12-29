/** A tile drawn: the one place that decides what a bar, a line, an area or a cell looks like. */
import {
  areaY,
  barX,
  barY,
  cell,
  defineChart,
  dot,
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
import { useMemo } from 'react'

import type { Cell, Labels, Row, Table, Tile } from './api'
import { label, quantity, tick } from './format'

const HUES = 8
/** The colour of a label by its place among all labels, so a filter never repaints it. A ninth one is grey. */
const hue = (at: number) => (at >= 0 && at < HUES ? `var(--series-${at + 1})` : 'var(--muted)')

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

/** The column a chart draws as length, height or colour: a bar lies on its side where `y` is no number. */
const measure = (tile: Tile, columns: Table['columns']) =>
  tile.mark === 'cells' ? tile.color! : tile.mark === 'bar' && columns[tile.y!] !== 'number' ? tile.x! : tile.y!

function framed(tile: Tile, columns: Table['columns'], rows: Row[], labels: Labels): Frame {
  const sideways = tile.mark === 'bar' && columns[tile.y!] !== 'number'
  const value = measure(tile, columns)
  const along = sideways ? tile.y! : tile.x!
  const totals = new Map<string, number>()
  for (const row of rows) {
    const amount = row[value] as number
    const stacked = tile.mark === 'bar' || tile.mark === 'area'
    const bar = stacked ? `${row[along]}|${tile.facet && row[tile.facet]}|${amount < 0}` : String(totals.size)
    totals.set(bar, (totals.get(bar) ?? 0) + amount)
  }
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
    low: Math.min(0, ...totals.values()),
    high: Math.max(0, ...totals.values()),
    kinds: coloured ? ordered(rows, tile.color!, labels) : [],
    colour: (kind) => (coloured ? hue(every.indexOf(kind)) : hue(0)),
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
  const series = (row: Row) => (tile.color === null ? value : String(row[tile.color]))
  const key = (row: Row) => `${step(row)}|${tile.mark === 'cells' ? row[tile.y!] : series(row)}`
  const names = kinds.map(String)

  const content = (points: readonly Point[]) => {
    const first = points[0]!.datum
    return {
      title: tile.mark === 'cells' ? `${label(first[tile.x!])} · ${label(first[tile.y!])}` : label(first[along]),
      rows: [...new Set(points.map((point) => point.datum))].map((datum) => ({
        label: tile.mark === 'cells' || tile.color === null ? value : label(datum[tile.color]),
        value: `${quantity(amount(datum) + 0)} ${tile.unit}`.trimEnd(),
        color: tile.mark === 'cells' ? ramp(share(frame, amount(datum))) : frame.colour(series(datum)),
      })),
    }
  }
  const common = {
    color: {
      scale: scaleOrdinal<string, string>()
        .domain(tile.color === null ? [value] : names)
        .range(tile.color === null ? [hue(0)] : names.map(frame.colour)),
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
  const baseline = { stroke: 'var(--axis)' }
  const gap = { stroke: 'var(--surface)', strokeWidth: 2 }
  const axis = { label: tile.unit || value, ticks: { format: tick } }

  if (tile.mark === 'cells')
    return defineChart({
      marks: [cell(rows, { x: step, y: (row) => String(row[tile.y!]), color: amount, key, inset: 1 })],
      scales: { x: band(steps, 12), y: band(down, 24) },
      ...common,
      color: { scale: shades(frame) },
    })

  if (sideways) {
    const single = tile.color === null
    const top = high * (single ? 1.18 : 1)
    const bars = barX(rows, { x: amount, y: step, color: series, key, ...gap, maxThickness: 24, radius: { end: 4, stack: 'outer' } })
    const tips = decorative(text(single ? rows : [], { x: amount, y: step, text: (row) => quantity(amount(row)), anchor: 'start', dx: 6, fill: 'var(--ink)', fontSize: 12 }))
    return defineChart({
      marks: [bars, tips, ruleX([0], baseline)],
      scales: { x: { scale: scaleLinear().domain([low, top]), nice: true, grid: true, axis }, y: band(steps, 40) },
      focus: 'group-y',
      ...common,
    })
  }

  const y = { scale: scaleLinear().domain([low, high]), nice: true, grid: true, axis }
  if (tile.mark === 'bar')
    return defineChart({
      marks: [barY(rows, { x: step, y: amount, color: series, key, ...gap, maxThickness: 28, radius: { end: 4, stack: 'outer' } }), ruleY([0], baseline)],
      scales: { x: band(steps, 12), y },
      focus: 'group-x',
      ...common,
    })

  const drawn = <X extends string | number | Date>(position: (row: Row) => X) => [
    areaY(tile.mark === 'area' ? rows : [], { x: position, y: amount, color: series, key, fillOpacity: 0.9, stroke: 'var(--surface)', strokeWidth: 1.5 }),
    lineY(tile.mark === 'line' ? rows : [], { x: position, y: amount, color: series, key, strokeWidth: 2 }),
    dot(tile.mark === 'line' && steps.length <= 12 ? rows : [], { x: position, y: amount, color: series, key, r: 4, ...gap }),
  ]
  const rest = { focus: 'group-x', maxFocusDistance: Number.POSITIVE_INFINITY, ...common } as const
  const guides = [ruleY([0], baseline), crosshair({ x: { label: false }, y: false })]
  if (columns[along] === 'time')
    return defineChart({ marks: [...drawn((row) => time(row[along])), ...guides], scales: { x: { scale: scaleUtc }, y }, ...rest })
  if (columns[along] === 'number') {
    const x = { scale: scaleLinear, axis: { ticks: { values: thinned(steps as number[], 8), format: (one: number) => label(one) } } }
    return defineChart({ marks: [...drawn((row) => row[along] as number), ...guides], scales: { x, y }, ...rest })
  }
  return defineChart({ marks: [...drawn(step), ...guides], scales: { x: { scale: scalePoint<string>().domain(steps.map(String)) }, y }, ...rest })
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

/** A tile's rows as its chart: one panel, or one per label of `facet`, every panel on the same scale. */
export function TileChart({ tile, table, labels }: { tile: Tile; table: Table; labels: Labels }) {
  const drawing = useMemo(() => {
    const drawn = table.rows.filter((row) => typeof row[measure(tile, table.columns)] === 'number')
    const frame = framed(tile, table.columns, drawn, labels)
    const sorted = sort(drawn, frame)
    const panels = tile.facet === null ? [null] : ordered(drawn, tile.facet, labels)
    return {
      frame,
      left: table.rows.length - drawn.length,
      panels: panels.map((panel) => ({
        panel,
        definition: define(frame, tile.facet === null ? sorted : sorted.filter((row) => row[tile.facet!] === panel)),
      })),
    }
  }, [tile, table, labels])
  const { frame, panels, left } = drawing
  if (table.rows.length === 0) return <p className="muted">The view returns no row for this selection.</p>
  const height = heightOf(frame, panels.length)
  return (
    <>
      {tile.mark === 'cells' ? <Ramp frame={frame} /> : frame.kinds.length > 1 ? <Legend frame={frame} /> : null}
      <div className={panels.length > 1 ? 'panels' : undefined}>
        {panels.map(({ panel, definition }) => (
          <figure key={String(panel)}>
            {panel !== null && <figcaption>{label(panel)}</figcaption>}
            <Chart definition={definition} height={height} ariaLabel={panel === null ? tile.title : `${tile.title}, ${label(panel)}`} />
          </figure>
        ))}
      </div>
      {left > 0 && <p className="muted small">{left} rows have no finite number, and are in the table alone.</p>}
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

function heightOf({ tile, sideways, steps, down }: Frame, panels: number): number {
  if (sideways) return 48 + steps.length * 34
  if (tile.mark === 'cells') return 48 + down.length * 34
  return panels > 1 ? 210 : 280
}

function Legend({ frame: { tile, kinds, colour } }: { frame: Frame }) {
  return (
    <ul className="legend">
      {kinds.map((kind) => (
        <li key={String(kind)}>
          <span className={tile.mark === 'line' ? 'swatch line' : 'swatch'} style={{ background: colour(String(kind)) }} />
          {label(kind)}
        </li>
      ))}
    </ul>
  )
}

function Ramp({ frame }: { frame: Frame }) {
  return (
    <div className="legend">
      {quantity(frame.low)}
      <span className="ramp" />
      {quantity(frame.high)} {frame.tile.unit}
    </div>
  )
}
