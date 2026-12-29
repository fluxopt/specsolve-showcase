import { lazy, Suspense } from 'react'

import { useModel } from './api'
import { Problems, Segment } from './parts'
import { go, link, said } from './place'
import { useWorkspace } from './workspace'

const Math = lazy(() => import('./Math'))
const AS = [['math', 'Maths'], ['yaml', 'YAML']] as const

/** The whole spec of one scenario, for reading from top to bottom. */
export function Model() {
  const { place, project, cases } = useWorkspace()
  const names = Object.keys(project.scenarios)
  const scenario = place.asked.get('scenario') || cases.find((name) => names.includes(name)) || names[0] || ''
  const as = place.asked.get('as') === 'yaml' ? 'yaml' : 'math'
  const { data, error } = useModel(scenario)
  return (
    <>
      <div className="head">
        <div>
          <h1>Model</h1>
          <p className="lede">The spec as this scenario solves it, with its patches laid over model.yaml.</p>
        </div>
        <div className="act">
          <select aria-label="Scenario" value={scenario} onChange={(event) => go(link('model', '', said(place.asked, 'scenario', [event.target.value])))}>
            {names.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          <Segment of={AS} on={as} pick={(one) => go(link('model', '', said(place.asked, 'as', [one])))} name="Show the model as" />
        </div>
      </div>
      {error ? <Problems error={error} /> : !data && <p className="note">Reading the model…</p>}
      {data && !error && as === 'math' && (
        <Suspense fallback={<p className="note">Typesetting…</p>}>
          <Math markdown={data.markdown} />
        </Suspense>
      )}
      {data && !error && as === 'yaml' && <pre>{data.yaml}</pre>}
    </>
  )
}
