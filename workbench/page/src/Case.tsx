/** One case up close, and a new one made by moving the levers of another. */
import { useState } from 'react'

import { useSaveScenario, useSolve, type Lever, type Value } from './api'
import { short, took, when } from './format'
import { Badge, Dialog, Problems } from './parts'
import { link } from './place'
import { figuresIn, useWorkspace, type Case } from './workspace'

export function CaseDialog({ of, close }: { of: Case; close: () => void }) {
  const { project, known, figures } = useWorkspace()
  const solve = useSolve()
  const [trying, setTrying] = useState(false)
  const file = project.scenarios[of.name]
  const levers = file?.levers ?? movedBy(project.levers, of.run?.asked[of.name]?.levers ?? {})
  const against = known.find((one) => one.filed && one.name !== of.name && one.run?.status === 'optimal')
  const asked = of.run?.asked[of.name]
  if (trying) return <TryDialog from={of.name} close={close} />
  return (
    <Dialog title={of.name} close={close}>
      {file?.description && <p>{file.description}</p>}
      <Badge of={of} />
      {of.job?.state === 'running' && <p className="note">It has been solving for {took(of.job.started!, null)}.</p>}
      {of.job?.error && <Problems error={of.job.error} />}
      {of.status?.problems && <Problems error={of.status.problems.join('\n')} />}
      <dl className="facts">
        <dt>Levers</dt>
        <dd>
          {Object.keys(levers).length === 0 && 'all at their defaults'}
          {Object.entries(levers).map(([name, value]) => (
            <code key={name}>
              {name}: {String(value)}
            </code>
          ))}
        </dd>
        {file && file.patches.length > 0 && (
          <>
            <dt>Patches</dt>
            <dd>
              {file.patches.map((patch) => (
                <a key={patch} href={link('model', '', { scenario: of.name })}>
                  <code>{patch}</code>
                </a>
              ))}
            </dd>
          </>
        )}
        {of.figures &&
          figuresIn(figures).map((name) => (
            <div key={name} className="contents">
              <dt>{name.replaceAll('_', ' ')}</dt>
              <dd>{typeof of.figures![name] === 'number' ? short(of.figures![name]) : '–'}</dd>
            </div>
          ))}
        {of.run && asked && (
          <>
            <dt>Run</dt>
            <dd>
              <code>{of.run.run}</code> {when(asked.at)}
            </dd>
          </>
        )}
      </dl>
      {of.run?.conflict && (
        <>
          <h3>What excludes a solution</h3>
          <pre>{of.run.conflict}</pre>
        </>
      )}
      <div className="act">
        {file && !of.job && (of.status?.state === 'unsolved' || of.status?.state === 'changed') && (
          <button className="btn go" onClick={() => (solve.mutate([{ scenario: of.name, levers: {} }]), close())}>
            Solve
          </button>
        )}
        {file && Object.keys(project.levers).length > 0 && (
          <button className="btn" onClick={() => setTrying(true)}>
            Try other levers
          </button>
        )}
        {against && of.run?.status === 'optimal' && (
          <a className="btn" href={link('review', '', { since: 'cases', one: against.name, other: of.name })} onClick={close}>
            Compare with {against.name}
          </a>
        )}
      </div>
      {!file && of.run && <Keep of={of} levers={levers} close={close} />}
    </Dialog>
  )
}

/** The levers of *asked* that are not where project.yaml has them. */
const movedBy = (levers: Record<string, Lever>, asked: Record<string, Value>) =>
  Object.fromEntries(Object.entries(asked).filter(([name, value]) => value !== levers[name]?.default))

/** Save what was tried as a scenario file, and ask it, which takes no solve because its run is there. */
function Keep({ of, levers, close }: { of: Case; levers: Record<string, Value>; close: () => void }) {
  const { project } = useWorkspace()
  const [name, setName] = useState('')
  const save = useSaveScenario()
  const solve = useSolve()
  const from = Object.keys(project.scenarios).filter((one) => of.name.startsWith(`${one} `)).sort((a, b) => b.length - a.length)[0]
  const keep = async () => {
    await save.mutateAsync({ name, scenario: { description: '', levers, patches: project.scenarios[from ?? '']?.patches ?? [] } })
    await solve.mutateAsync([{ scenario: name, levers: {} }])
    close()
  }
  return (
    <form className="keep" onSubmit={(event) => (event.preventDefault(), void keep().catch(() => undefined))}>
      <label>
        <span>Keep it as a scenario of the project</span>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="its name" aria-label="Name of the scenario" />
      </label>
      <button className="btn" disabled={name === '' || save.isPending}>
        Save scenarios/{name || '…'}.yaml
      </button>
      {save.error && <Problems error={save.error} />}
    </form>
  )
}

/** Move the levers of a case and solve it as it is then. Nothing is written to the project. */
export function TryDialog({ from, close }: { from?: string; close: () => void }) {
  const { project, cases, await: awaits } = useWorkspace()
  const names = Object.keys(project.scenarios)
  const [scenario, setScenario] = useState(from ?? cases.find((name) => names.includes(name)) ?? names[0]!)
  const [moved, setMoved] = useState<Record<string, Value>>({})
  const solve = useSolve()
  const own = project.scenarios[scenario]?.levers ?? {}
  const settled = Object.fromEntries(Object.entries(project.levers).map(([name, lever]) => [name, own[name] ?? lever.default]))
  const changes = Object.fromEntries(Object.entries(moved).filter(([name, value]) => value !== settled[name]))
  const submit = async () => {
    const [job] = await solve.mutateAsync([{ scenario, levers: changes }])
    awaits(job!.label)
    close()
  }
  return (
    <Dialog title="Try levers" close={close}>
      <p className="note">The answer joins the cases once it is solved. Nothing is written to the project until you keep it.</p>
      <form className="levers" onSubmit={(event) => (event.preventDefault(), void submit().catch(() => undefined))}>
        <label>
          <span>Start from</span>
          <select value={scenario} onChange={(event) => (setScenario(event.target.value), setMoved({}))}>
            {names.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        {Object.entries(project.levers).map(([name, lever]) => (
          <label key={name} className={name in changes ? 'moved' : undefined}>
            <span>{name}</span>
            <Input name={name} lever={lever} value={moved[name] ?? settled[name]!} set={(value) => setMoved({ ...moved, [name]: value })} />
            <small className="note">{lever.description}</small>
          </label>
        ))}
        {solve.error && <Problems error={solve.error} />}
        <div className="act">
          <button className="btn go" disabled={Object.keys(changes).length === 0 || solve.isPending}>
            Solve
          </button>
        </div>
      </form>
    </Dialog>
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
  if (typeof lever.default === 'boolean') return <input aria-label={name} type="checkbox" checked={value === true} onChange={(event) => set(event.target.checked)} />
  if (typeof lever.default === 'number')
    return (
      <input aria-label={name} type="number" step="any" value={String(value)} onChange={(event) => Number.isFinite(event.target.valueAsNumber) && set(event.target.valueAsNumber)} />
    )
  return <input aria-label={name} type="text" value={String(value)} onChange={(event) => set(event.target.value)} />
}
