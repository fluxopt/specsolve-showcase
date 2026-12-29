/** Long scales cut into steps: which there are, how many each makes, and what a stretch of them is in labels. */
import type { Cell, Dimension, Kind, Tile } from './api'

/** A step as a tile names it: a period of time, how many labels of a number go together, or a part of a time as `.hour`. */
export interface Step {
  every: string
  /** How many of them a scale has. */
  points: number
}

const HOUR = 3_600_000
/** The length of a period, roughly for those that vary, which is near enough to count them. */
const PERIODS: [string, number][] = [['hour', HOUR], ['day', 24 * HOUR], ['week', 168 * HOUR], ['month', 730.5 * HOUR], ['quarter', 2191.5 * HOUR], ['year', 8766 * HOUR]] // prettier-ignore
const TOGETHER = [2, 3, 4, 6, 12, 24, 48, 168, 672, 2016]

/** A label of time as a moment, one without a zone being as it is written. */
export const moment = (label: Cell | undefined) => {
  const text = String(label)
  return Date.parse(/T[^Z+]*$/.test(text) ? `${text}Z` : text)
}

/** The steps that are longer than from one label to the next, the finest first. */
export function stepsOf(kind: Kind, labels: string[]): Step[] {
  if (labels.length < 3 || kind === 'text') return []
  const [first, last] = kind === 'time' ? [moment(labels[0]), moment(labels.at(-1))] : [Number(labels[0]), Number(labels.at(-1))]
  const apart = (last - first) / (labels.length - 1)
  const lengths: [string, number][] = kind === 'time' ? PERIODS : TOGETHER.map((many) => [String(many), many])
  return lengths
    .filter(([, length]) => length > apart * 1.01 && length <= last - first)
    .map(([every, length]) => ({ every, points: Math.ceil((last - first + apart) / length) }))
}

/** The parts of a time that a tile can name, the period that has each of them once, and how many there are. */
export const PARTS: Record<string, { words: string; within: string; points: number }> = {
  '.hour': { words: 'Hour of the day', within: 'day', points: 24 },
  '.weekday': { words: 'Weekday', within: 'week', points: 7 },
  '.month': { words: 'Month of the year', within: 'year', points: 12 },
}

export const isPart = (step: Step | null) => step !== null && step.every in PARTS

/** The parts that come again in a scale of *steps*. */
export const partsOf = (steps: Step[]): Step[] =>
  Object.entries(PARTS).flatMap(([every, { within, points }]) => (steps.some((one) => one.every === within) ? [{ every, points }] : []))

/** What a label of *column* stands for: a step from there on, or `.hour`, which is a number that is written as a time. */
export const stepOf = (tile: Tile, column: string) => (tile.show !== null && column.endsWith('.hour') ? '.hour' : tile.every[column])

const kept = new WeakMap<Dimension, Map<string, string[]>>()

/** The labels of *dim* from the first end to the last, a date as the last end being all of that day. */
export function within(dim: Dimension, ends: [string, string] | undefined): string[] {
  const of = kept.get(dim) ?? new Map<string, string[]>()
  kept.set(dim, of)
  const key = ends?.join() ?? ''
  if (!of.has(key)) {
    const every = of.get('') ?? dim.labels.map(String)
    of.set('', every)
    if (ends) of.set(key, every.filter(dim.kind === 'number' ? (one) => +one >= +ends[0] && +one <= +ends[1] : (one) => one >= ends[0] && (one <= ends[1] || one.startsWith(ends[1]))))
  }
  return of.get(key)!
}

/** The first and the last label of a stretch of steps, given the label that its first and its last step start at. */
export function finer(first: Cell, last: Cell, step: Step | null): [string, string] {
  if (!step) return [String(first), String(last)]
  const many = Number(step.every)
  if (many) return [String(first), String(Number(last) + many - 1)]
  const end = new Date(moment(last))
  if (step.every === 'hour') return [String(first), String(last).replace(/:\d\d:\d\d.*$/, ':59:59')]
  if (step.every === 'week') end.setUTCDate(end.getUTCDate() + 6)
  const months = { month: 1, quarter: 3, year: 12 }[step.every]
  if (months) end.setUTCMonth(end.getUTCMonth() + months, 0)
  return [String(first).slice(0, 10), end.toISOString().slice(0, 10)]
}
