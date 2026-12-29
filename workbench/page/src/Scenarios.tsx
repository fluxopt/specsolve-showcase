import { useState } from 'react'

import {
  client,
  useCancel,
  useJobs,
  useProject,
  useRuns,
  useSolve,
  useStatus,
  waiting,
  type Job,
  type Lever,
  type Project,
  type Value,
} from './api'
import { took } from './format'
import { Badge, Ended, Problems, Snippet, Standing } from './parts'
import { link } from './route'

export function Scenarios() {
  const { data: project, error } = useProject()
  if (error) return <Problems error={error} />
  if (!project) return <p className="muted">Reading the project…</p>
  return (
    <>
      <header className="intro">
        <h1>Scenarios</h1>
        <p>Each is a file in the project folder. A run answers it, and is kept.</p>
      </header>
      <List project={project} />
      <Try project={project} />
      <Solves />
    </>
  )
}

function List({ project }: { project: Project }) {
  const { data: states, error } = useStatus()
  const solve = useSolve()
  const open = states?.filter((one) => one.state === 'changed' || one.state === 'unsolved').map((one) => one.scenario) ?? []
  return (
    <section className="card">
      <header>
        <h2>In the project</h2>
        {open.length > 0 && (
          <button className="primary" onClick={() => solve.mutate(open.map((scenario) => ({ scenario, levers: {} })))}>
            Solve {open.length === 1 ? open[0] : `${open.length} scenarios`}
          </button>
        )}
      </header>
      {error && <Problems error={error} />}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>scenario</th>
              <th>state</th>
              <th>what it changes</th>
              <th>run</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(project.scenarios).map(([name, scenario]) => {
              const status = states?.find((one) => one.scenario === name)
              return (
                <tr key={name}>
                  <td>
                    <strong>{name}</strong>
                    <div className="muted small">{scenario.description}</div>
                  </td>
                  <td>
                    {status ? <Standing status={status} /> : <span className="muted">checking…</span>}
                    {status?.problems && <Problems error={status.problems.join('\n')} />}
                  </td>
                  <td>
                    {Object.entries(scenario.levers).map(([lever, value]) => (
                      <code key={lever} className="tag">
                        {lever} {String(value)}
                      </code>
                    ))}
                    {scenario.patches.map((patch) => (
                      <a key={patch} className="tag" href={link('model', '', { scenario: name })}>
                        {patch}
                      </a>
                    ))}
                  </td>
                  <td>
                    <code className="muted">{status?.run ?? '–'}</code>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** Move the levers of a scenario and solve it as it is then, with nothing written to the project. */
function Try({ project }: { project: Project }) {
  const names = Object.keys(project.scenarios)
  const [scenario, setScenario] = useState(names.includes('base') ? 'base' : names[0]!)
  const [moved, setMoved] = useState<Record<string, Value>>({})
  const solve = useSolve()
  const own = project.scenarios[scenario]?.levers ?? {}
  const settled = Object.fromEntries(Object.entries(project.levers).map(([name, lever]) => [name, own[name] ?? lever.default]))
  const changes = Object.fromEntries(Object.entries(moved).filter(([name, value]) => value !== settled[name]))
  const none = Object.keys(changes).length === 0
  if (Object.keys(project.levers).length === 0) return null
  const patches = project.scenarios[scenario]?.patches ?? []
  const levers = Object.entries({ ...own, ...changes }).map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
  return (
    <section className="card">
      <header>
        <h2>Try something</h2>
        <button className="primary" disabled={none || solve.isPending} onClick={() => solve.mutate([{ scenario, levers: changes }])}>
          Solve
        </button>
      </header>
      <div className="levers">
        <label>
          <span>start from</span>
          <select aria-label="start from" value={scenario} onChange={(event) => (setScenario(event.target.value), setMoved({}))}>
            {names.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        {Object.entries(project.levers).map(([name, lever]) => (
          <label key={name} className={name in changes ? 'moved' : undefined}>
            <span>{name}</span>
            <Input name={name} lever={lever} value={moved[name] ?? settled[name]!} set={(value) => setMoved({ ...moved, [name]: value })} />
            <small className="muted">{lever.description}</small>
          </label>
        ))}
      </div>
      {solve.error && <Problems error={solve.error} />}
      {!none && (
        <details>
          <summary>Keep it as a scenario</summary>
          <p className="muted small">The page never writes to the project. Save this as a file, and it is a scenario like the others.</p>
          <Snippet
            file="scenarios/your_name.yaml"
            text={`description: \nlevers: {${levers.join(', ')}}\n${patches.length ? `patches: [${patches.join(', ')}]\n` : ''}`}
          />
        </details>
      )}
    </section>
  )
}

function Input({ name, lever, value, set }: { name: string; lever: Lever; value: Value; set: (value: Value) => void }) {
  if (lever.choices.length > 0)
    return (
      <select aria-label={name} value={String(value)} onChange={(event) => set(lever.choices.find((one) => String(one) === event.target.value)!)}>
        {lever.choices.map((one) => (
          <option key={String(one)}>{String(one)}</option>
        ))}
      </select>
    )
  if (typeof lever.default === 'boolean')
    return <input aria-label={name} type="checkbox" checked={value === true} onChange={(event) => set(event.target.checked)} />
  if (typeof lever.default === 'number')
    return (
      <input
        aria-label={name}
        type="number"
        step="any"
        value={String(value)}
        onChange={(event) => Number.isFinite(event.target.valueAsNumber) && set(event.target.valueAsNumber)}
      />
    )
  return <input aria-label={name} type="text" value={String(value)} onChange={(event) => set(event.target.value)} />
}

/** What was solved outside the scenario files, and what is being solved now. */
function Solves() {
  const { data: jobs = [] } = useJobs()
  const { data: runs = [] } = useRuns()
  const { data: project } = useProject()
  const cancel = useCancel()
  const under = jobs.filter((job) => job.state !== 'done')
  const tried = runs
    .flatMap((run) => Object.entries(run.asked).map(([name, asked]) => ({ name, at: asked.at, run })))
    .filter((one) => !(one.name in (project?.scenarios ?? {})))
    .sort((a, b) => b.at.localeCompare(a.at))
  if (under.length === 0 && tried.length === 0) return null
  const base = Object.keys(project?.scenarios ?? {})
  return (
    <section className="card">
      <header>
        <h2>Solves</h2>
      </header>
      <ul className="solves">
        {under.map((job) => (
          <li key={job.id}>
            <code>{job.label}</code>
            <Progress job={job} />
            {waiting(job) && (
              <button className="link" onClick={() => cancel.mutate(job.id)}>
                Cancel
              </button>
            )}
            {job.error && <Problems error={job.error} />}
          </li>
        ))}
        {tried.map(({ name, run }) => (
          <li key={name}>
            <code>{name}</code>
            <Ended status={run.status} />
            <a href={link('compare', '', { one: base.find((one) => name.startsWith(`${one} `)) ?? '', other: name })}>Compare</a>
            {run.conflict && (
              <details>
                <summary>What excludes a solution</summary>
                <pre>{run.conflict}</pre>
              </details>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function Progress({ job }: { job: Job }) {
  if (job.state === 'failed') return <Badge tone="critical">failed</Badge>
  if (job.state === 'running')
    return (
      <span className="running" role="status">
        solving, {took(job.started!, null)}
      </span>
    )
  return <Badge tone="quiet">{job.state === 'queued' ? 'waiting' : job.state}</Badge>
}

/** Everything a finished solve may have changed is read again. */
export function refresh(): void {
  for (const key of ['status', 'runs', 'dashboard', 'compare']) void client.invalidateQueries({ queryKey: [key] })
}
