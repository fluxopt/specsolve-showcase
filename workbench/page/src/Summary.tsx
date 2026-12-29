/** What a board says of the cases as a whole: their key figures, and what makes each of them differ from the first. */
import type { ReactNode } from 'react'

import { useDifferences, type Move } from './api'
import { FigureTable } from './Explore'
import { change, label, short } from './format'
import { Problems } from './parts'
import { link } from './place'
import { asked, nameOf, viewOf } from './view'
import { figuresIn, useWorkspace } from './workspace'

/** How many quantities and how many prices a case has here. The review has them all. */
const MOST = { quantities: 4, prices: 2 }
/** What moves less than this part of the most there is in its unit is left to the review. */
const TRIFLE = 0.001

export function KeyFigures() {
  const { cases, known, figures, project } = useWorkspace()
  const rows = cases.map((name) => known.find((one) => one.name === name)?.figures).filter((row) => row != null)
  if (!figures || rows.length === 0)
    return (
      <p className="note">
        Write a view with a row per scenario, and name it as <code>figures</code> in <code>project.yaml</code>.
      </p>
    )
  return (
    <>
      <FigureTable table={{ columns: figures.columns, rows }} about={(name) => project.scenarios[name]?.description} />
      <p className="note said">{figures.note}</p>
    </>
  )
}

export function Differences() {
  const { cases } = useWorkspace()
  const { data, error, isPlaceholderData } = useDifferences(cases)
  if (error) return <Problems error={error} />
  if (!data) return <p className="note">Comparing every number of the answers…</p>
  const others = Object.keys(data.others)
  if (data.first === null || others.length === 0) return <p className="note">Tick another case on the left to see what makes it differ.</p>
  return (
    <div className={isPlaceholderData ? 'cards waiting' : 'cards'}>
      {others.map((name) => (
        <Different key={name} name={name} first={data.first!} moves={data.others[name]!} />
      ))}
    </div>
  )
}

/** One case beside the first: what it sets otherwise, and what that moves most. */
function Different({ name, first, moves }: { name: string; first: string; moves: Record<'quantities' | 'prices', Move[]> }) {
  const { figures, known } = useWorkspace()
  const [figure] = figuresIn(figures)
  const [from, to] = [first, name].map((one) => known.find((other) => other.name === one)?.figures?.[figure ?? ''])
  const large = { quantities: moves.quantities.filter((one) => one.share >= TRIFLE).slice(0, MOST.quantities), prices: moves.prices.filter((one) => one.share >= TRIFLE).slice(0, MOST.prices) }
  const open = (move: Move) => {
    const { view, kept } = viewOf(move.tile, [])
    return link('explore', '', asked(view, kept, [first, name]))
  }
  return (
    <section className="card" aria-label={`${name} beside ${first}`}>
      <h3>
        {name}
        {typeof from === 'number' && typeof to === 'number' && (
          <span>
            {figure!.replaceAll('_', ' ')} {change(from, to) || 'the same'}
          </span>
        )}
      </h3>
      <Sets name={name} first={first} />
      {moves.quantities.length + moves.prices.length === 0 ? (
        <p>Every number is as in {first}.</p>
      ) : (
        <>
          <Moves title="Quantities" moves={large.quantities} name={(move) => <a href={open(move)}>{nameOf(move.tile.show!)}</a>} />
          <Moves title="Prices" moves={large.prices} name={(move) => <a href={open(move)}>{nameOf(move.tile.show!)}</a>} />
          <a className="plain" href={link('review', '', { since: 'cases', one: first, other: name })}>
            All that differs
          </a>
        </>
      )}
    </section>
  )
}

/** The levers and patches in which *name* is not as *first*. */
function Sets({ name, first }: { name: string; first: string }) {
  const { known, project } = useWorkspace()
  const levers = (one: string) => known.find((other) => other.name === one)?.run?.asked[one]?.levers ?? {}
  const patches = (one: string) => project.scenarios[one]?.patches ?? []
  const [was, is] = [levers(first), levers(name)]
  const moved = Object.keys(is).filter((lever) => is[lever] !== was[lever])
  const more = patches(name).filter((patch) => !patches(first).includes(patch))
  const less = patches(first).filter((patch) => project.scenarios[name] && !patches(name).includes(patch))
  if (moved.length + more.length + less.length === 0) return null
  return (
    <p className="sets">
      {moved.map((lever) => (
        <span key={lever}>
          {lever.replaceAll('_', ' ')} {String(was[lever] ?? '–')} → <b>{String(is[lever])}</b>
        </span>
      ))}
      {more.map((patch) => (
        <span key={patch}>
          with the patch <b>{patch}</b>
        </span>
      ))}
      {less.map((patch) => (
        <span key={patch}>
          without the patch <b>{patch}</b>
        </span>
      ))}
    </p>
  )
}

interface Moving {
  title: string
  moves: Move[]
  name: (move: Move) => ReactNode
  picked?: Move | undefined
}
/** A row an entry: where it moves, from what to what, and how its labels were put together. */
export function Moves({ title, moves, name, picked }: Moving) {
  const { entries } = useWorkspace()
  if (moves.length === 0) return null
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label={title}>
      <table className="moves">
        <caption>{title}</caption>
        <tbody>
          {moves.map((move) => (
            <tr key={move.tile.show} aria-selected={picked && move === picked}>
              <th scope="row">
                {name(move)} {Object.values(move.at).map((one) => label(one)).join(', ')}
                <small>{entries.find((one) => one.table === move.tile.show)?.description}</small>
              </th>
              <td>
                {told(move.before)} → <b>{told(move.after)}</b> <small>{move.unit}</small>
                {move.how && (
                  <small className="how" title={move.said}>
                    {move.how}
                  </small>
                )}
              </td>
              <td>{move.before !== null && move.after !== null && change(move.before, move.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const told = (value: number | null) => (value === null ? 'none' : short(value))
