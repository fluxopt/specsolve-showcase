import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'

import { client, useCheck, useJobs, useProject, waiting } from './api'
import { Compare } from './Compare'
import { Dashboard } from './Dashboard'
import { took } from './format'
import { Model } from './Model'
import { Problems } from './parts'
import { link, useRoute, type Route } from './route'
import { refresh, Scenarios } from './Scenarios'
import { Sql } from './Sql'
import './style.css'

function App() {
  const route = useRoute()
  const { data: project } = useProject()
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [route.page, route.name])
  useEffect(() => {
    document.title = [route.name || route.page, project?.name ?? 'workbench'].join(' · ')
  }, [route.page, route.name, project?.name])
  return (
    <div className="app">
      <Side route={route} />
      <main>
        <Checked />
        <Page route={route} />
      </main>
    </div>
  )
}

function Page({ route }: { route: Route }) {
  if (route.page === 'dashboards') return <Dashboard key={route.name} route={route} />
  if (route.page === 'compare') return <Compare route={route} />
  if (route.page === 'model') return <Model route={route} />
  if (route.page === 'sql') return <Sql />
  return <Scenarios />
}

function Side({ route }: { route: Route }) {
  const { data: project } = useProject()
  const at = (page: string, name = '') => (route.page === page && route.name === name ? 'page' : undefined)
  return (
    <nav className="side">
      <strong>{project?.name ?? 'workbench'}</strong>
      <a href={link('scenarios')} aria-current={at('scenarios')}>
        Scenarios
      </a>
      {Object.entries(project?.dashboards ?? {}).map(([name, title]) => (
        <a key={name} href={link('dashboards', name)} aria-current={at('dashboards', name)}>
          {title}
        </a>
      ))}
      <a href={link('compare')} aria-current={at('compare')}>
        Compare
      </a>
      <a href={link('model')} aria-current={at('model')}>
        Model
      </a>
      <a href={link('sql')} aria-current={at('sql')}>
        SQL
      </a>
      <Under />
    </nav>
  )
}

/** The solve that is running, on every page, and the signal to read everything again once one ends. */
function Under() {
  const { data: jobs = [] } = useJobs()
  const open = jobs.filter(waiting)
  const before = useRef(0)
  useEffect(() => {
    if (open.length < before.current) refresh()
    before.current = open.length
  }, [open.length])
  const running = open.find((job) => job.state === 'running')
  if (!running) return null
  return (
    <div className="under running" role="status">
      solving {running.label}
      <span className="muted small">
        {took(running.started!, null)}
        {open.length > 1 && `, ${open.length - 1} waiting`}
      </span>
    </div>
  )
}

/** What `workbench check` finds, on every page, because a run of a broken project is about something else. */
function Checked() {
  const { data } = useCheck()
  if (!data?.length) return null
  return <Problems error={data.map(({ problem, scenarios }) => problem + (scenarios.length ? ` (in ${scenarios.join(', ')})` : '')).join('\n')} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
