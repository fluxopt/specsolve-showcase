/** A change, as the files it is and as what it does to the results. */
import { useState } from 'react'

import { useChanges, useCompare, useSolve, useTile, type Asking, type Changes, type Comparison, type Moved, type Row, type Table } from './api'
import { DataTable, Grid } from './DataTable'
import { Drawing, FigureTable } from './Explore'
import { heading } from './chart'
import { change, short } from './format'
import { Problems, Segment } from './parts'
import { go, link, said } from './place'
import { arranged, nameOf, tileOf } from './view'
import { useWorkspace } from './workspace'

type Since = 'HEAD' | 'main' | 'cases'
const MOST = 8

export function Review() {
  const { place } = useWorkspace()
  const { data, error } = useChanges('HEAD')
  const asked = place.asked.get('since')
  const since: Since = asked === 'main' || asked === 'cases' ? asked : data === null ? 'cases' : 'HEAD'
  const of = [
    ...(data ? [['HEAD', 'Not committed'] as const] : []),
    ...(data?.branch ? [['main', 'This branch'] as const] : []),
    ['cases', 'Two cases'] as const,
  ]
  return (
    <>
      <div className="head">
        <div>
          <h1>Review</h1>
          <p className="lede">{since === 'cases' ? 'What two cases ask differently, and what comes of it.' : 'What a change writes, and what it does to the results.'}</p>
        </div>
        <Segment of={of} on={since} pick={(one) => go(link('review', '', { since: one, case: place.asked.getAll('case') }))} name="What to review" />
      </div>
      {error && <Problems error={error} />}
      {since === 'cases' ? <TwoCases /> : <Changed since={since} />}
    </>
  )
}

function Changed({ since }: { since: 'HEAD' | 'main' }) {
  const { place } = useWorkspace()
  const { data, error } = useChanges(since)
  if (error) return <Problems error={error} />
  if (data === undefined) return <p className="note">Asking every scenario as it was and as it is…</p>
  if (data === null) return <p>The project folder is not in a git repository, so there is nothing to compare it with.</p>
  if (data.files.length === 0)
    return (
      <p>
        Every file is as it was at commit <code>{data.commit}</code>.
      </p>
    )
  const picked = data.scenarios.find((one) => one.scenario === place.asked.get('of')) ?? data.scenarios.find((one) => isSolved(one.now)) ?? data.scenarios[0]
  return (
    <div className="two">
      <section aria-label="What it writes">
        <h2>
          What it writes <small>since {data.commit}</small>
        </h2>
        {data.files.map((file) => (
          <details key={file.path} className="file" open={data.files.length <= 6}>
            <summary>
              <code>{file.path}</code> <small>{file.state}</small>
            </summary>
            <Diff lines={file.diff} />
            {file.left > 0 && <p className="note">{file.left} more lines.</p>}
          </details>
        ))}
      </section>
      <section aria-label="What it does">
        <h2>What it does</h2>
        {!picked ? (
          <p>It changes no scenario’s question, so every result stays as it is.</p>
        ) : (
          <>
            {data.scenarios.length > 1 && (
              <Segment
                of={data.scenarios.map((one) => [one.scenario, one.scenario] as const)}
                on={picked.scenario}
                pick={(one) => go(link('review', '', said(place.asked, 'of', [one])))}
                name="Scenario"
              />
            )}
            <Effect key={picked.scenario} of={picked} />
          </>
        )}
      </section>
    </div>
  )
}

const isSolved = (asking: Asking | null): asking is { run: string; solved: true } => asking !== null && 'run' in asking && asking.solved

/** What a changed scenario comes to: beside what it was, or for a new one, beside the project's first. */
function Effect({ of }: { of: Changes['scenarios'][number] }) {
  const { known } = useWorkspace()
  const solve = useSolve()
  const { scenario, state, before, now } = of
  if (state === 'removed') return <p>{scenario} is removed.</p>
  if (now && 'problems' in now) return <Problems error={now.problems.join('\n')} />
  const base = known.find((one) => one.filed && one.name !== scenario && one.run?.status === 'optimal')
  if (!isSolved(now))
    return (
      <div className="notice">
        <span className="grow">
          <b>{scenario}</b> is {state === 'added' ? 'new' : 'changed'}, and has no answer yet.
        </span>
        <button className="btn go" onClick={() => solve.mutate([{ scenario, levers: {} }])}>
          Solve {scenario}
        </button>
      </div>
    )
  if (state === 'changed' && isSolved(before)) return <Difference one={before.run} other={now.run} names={['before', 'now']} />
  return (
    <>
      <p className="note">
        {state === 'added' ? `${scenario} is new` : `${scenario} was not solved as it was before`}
        {base ? `, so it is beside ${base.name}.` : ', and there is no other case to put it beside.'}
      </p>
      {base && <Difference one={base.name} other={now.run} names={[base.name, scenario]} />}
    </>
  )
}

function TwoCases() {
  const { place, known, cases } = useWorkspace()
  const names = known.filter((one) => one.run).map((one) => one.name)
  const one = place.asked.get('one') || cases[0] || names[0] || ''
  const other = place.asked.get('other') || cases.find((name) => name !== one) || names.find((name) => name !== one) || ''
  if (names.length < 2) return <p>Solve two cases first.</p>
  const pick = (side: 'one' | 'other') => (
    <select aria-label={side === 'one' ? 'From' : 'To'} value={side === 'one' ? one : other} onChange={(event) => go(link('review', '', { since: 'cases', one, other, [side]: event.target.value }))}>
      {names.map((name) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  )
  return (
    <>
      <div className="act">
        {pick('one')} <span className="note">beside</span> {pick('other')}
      </div>
      {one === other ? <p>That is one case twice.</p> : <Difference key={`${one}|${other}`} one={one} other={other} names={[one, other]} wide />}
    </>
  )
}

interface Compared {
  /** A label or a run, for each side. */
  one: string
  other: string
  names: [string, string]
  /** Whether there is room for the question beside its answer. */
  wide?: boolean
}

function Difference({ one, other, names, wide }: Compared) {
  const { data, error, isPlaceholderData } = useCompare(one, other)
  if (error) return <Problems error={error} />
  if (!data || isPlaceholderData) return <p className="note">Comparing the two runs…</p>
  if (data.runs[0] === data.runs[1]) return <p>Both ask the same question, so they are one run with one answer.</p>
  return (
    <div className={wide ? 'two' : undefined}>
      {wide && (
        <section aria-label="What is asked">
          <h2>What is asked</h2>
          <Asked data={data} names={names} />
        </section>
      )}
      <section aria-label="What comes of it">
        {wide && <h2>What comes of it</h2>}
        <Answer data={data} names={names} />
        {!wide && Object.keys(data.sources).length > 0 && (
          <>
            <h3>The input it moves</h3>
            <Inputs data={data} names={names} />
          </>
        )}
      </section>
    </div>
  )
}

function Answer({ data, names }: { data: Comparison; names: [string, string] }) {
  const [picked, setPicked] = useState(0)
  const [all, setAll] = useState(false)
  const ended = data.objective.rows.flatMap((row) => [row.termination_condition, row.termination_condition_other]).filter((how) => how !== undefined && how !== 'optimal')
  if (ended.length > 0) return <p>One of them has no answer: {String(ended[0])}. Its case on the left says why.</p>
  if (data.moved.length === 0) return <p>Every number of the answer is the same.</p>
  const shown = all ? data.moved : data.moved.slice(0, MOST)
  const [one, other] = names
  return (
    <>
      {data.figures && <FigureTable table={{ ...data.figures, rows: ['one', 'other'].flatMap((side) => data.figures!.rows.filter((row) => row.scenario === side)) }} called={{ one, other }} />}
      <h3>What moved, and where it moved most</h3>
      <Grid head={['', 'at', one, other, '']} text={[1]} label="What moved">
        {shown.map((entry, at) => (
          <tr key={entry.table} aria-selected={at === picked}>
            <th scope="row">
              <button className="plain" aria-pressed={at === picked} onClick={() => setPicked(at)}>
                <code>{nameOf(entry.table)}</code>
              </button>
            </th>
            <td className="text">{Object.keys(entry.at).map((dim) => heading(dim, entry.at)).join(', ')}</td>
            <td>{short(entry.before)}</td>
            <td>{short(entry.after)}</td>
            <td>
              <small>{change(entry.before, entry.after)}</small>
            </td>
          </tr>
        ))}
      </Grid>
      {data.moved.length > shown.length && (
        <button className="plain" onClick={() => setAll(true)}>
          Show all {data.moved.length}
        </button>
      )}
      <Before moved={shown[picked]!} runs={data.runs} names={names} />
    </>
  )
}

/** The entry that is picked, of both runs, held where it moved most. */
function Before({ moved, runs, names }: { moved: Moved; runs: [string, string]; names: [string, string] }) {
  const { entries, dims, to, known } = useWorkspace()
  const entry = entries.find((one) => one.table === moved.table)
  const scope = entry && { entry, dims, cases: names, keep: {} }
  const view = scope && arranged(scope)
  const at = view && Object.fromEntries(Object.keys(view.at).map((dim) => [dim, dim in moved.at ? String(moved.at[dim]) : view.at[dim]!]))
  const { data } = useTile(scope && view ? tileOf({ ...view, at: at! }, scope) : null, { [names[0]]: runs[0], [names[1]]: runs[1] })
  if (!entry || !data) return null
  const cases = names.every((name) => known.some((one) => one.name === name)) ? names : undefined
  return (
    <>
      <div className="head">
        <h3>
          {nameOf(entry.table)}, {entry.description}
          {Object.entries(at!).map(([dim, one]) => <small key={dim}> {dim} {one}</small>)}
        </h3>
        {cases && (
          <a className="btn" href={to(entry.table, cases)}>
            Explore
          </a>
        )}
      </div>
      <Drawing shown={data} labels={data.labels} height={230} />
    </>
  )
}

function Asked({ data, names }: { data: Comparison; names: [string, string] }) {
  const levers = Object.entries(data.levers)
  return (
    <>
      {levers.length > 0 && (
        <Grid head={['lever', ...names]} label="Levers">
          {levers.map(([name, values]) => (
            <tr key={name}>
              <th scope="row">
                <code>{name}</code>
              </th>
              {values.map((value, at) => (
                <td key={at}>{String(value)}</td>
              ))}
            </tr>
          ))}
        </Grid>
      )}
      {data.spec.length > 0 && (
        <>
          <h3>The model</h3>
          <Diff lines={data.spec.slice(2)} />
        </>
      )}
      {Object.keys(data.sources).length > 0 && <h3>The input</h3>}
      <Inputs data={data} names={names} />
    </>
  )
}

function Inputs({ data, names }: { data: Comparison; names: [string, string] }) {
  return Object.entries(data.sources).map(([name, rows]) => (
    <details key={name} className="file">
      <summary>
        <code>{name}</code> <small>{rows === null ? 'only one of them has it' : `${rows.height} ${rows.height === 1 ? 'row differs' : 'rows differ'}`}</small>
      </summary>
      {rows && <DataTable table={sideBySide(rows, names)} caption={name} />}
    </details>
  ))
}

/** *table* with its two columns of values last, each headed by whose they are. */
function sideBySide(table: Table, names: [string, string]): Table {
  const values = new Map([['value', names[0]], ['value_other', names[1]]].filter(([name]) => name! in table.columns) as [string, string][])
  const columns = [...Object.keys(table.columns).filter((name) => !values.has(name)), ...values.keys()]
  const renamed = (row: Row) => Object.fromEntries(columns.map((name) => [values.get(name) ?? name, row[name] ?? null]))
  return { columns: Object.fromEntries(columns.map((name) => [values.get(name) ?? name, table.columns[name]!])), rows: table.rows.map(renamed) }
}

function Diff({ lines }: { lines: string[] }) {
  return (
    <pre className="diff">
      {lines.map((line, at) => (
        <div key={at} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : line.startsWith('@@') ? 'hunk' : undefined}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}
