import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

import '@fontsource-variable/instrument-sans'

import { client, useChanges, useCheck, useJobs, useSilent, waiting } from './api'
import { Boards, Stale } from './Boards'
import { Named } from './chart'
import { Details, Explore } from './Explore'
import { took } from './format'
import { Model } from './Model'
import { Menu, Problems, Whole } from './parts'
import { back, go, link, TABS, type Tab } from './place'
import { Review } from './Review'
import { Sql } from './Sql'
import { SolveAll, Tree } from './Tree'
import { useWorkspace, WorkspaceProvider } from './workspace'
import './style.css'

const PAGES: Record<Tab, () => React.ReactNode> = { explore: Explore, boards: Boards, review: Review, model: Model, sql: Sql }

function App() {
  const { place, project } = useWorkspace()
  const [find, setFind] = useState('')
  const [open, setOpen] = useState(false)
  const middle = useRef<HTMLElement>(null)
  const { tab, name } = place
  const at = `${name}?${place.asked}`
  useEffect(() => {
    middle.current?.scrollTo(0, 0)
    document.title = [TABS[tab], project.name].join(' · ')
  }, [tab, name, project.name])
  const Page = PAGES[tab]
  const done = () => (setFind(''), setOpen(false))
  return (
    <Named value={project.colors}>
      <Top find={find} setFind={(text) => (setFind(text), setOpen(text !== '' || open))} toggle={() => setOpen(!open)} open={open} done={done} />
      <div className={tab === 'explore' ? 'app' : 'app plainly'}>
        <aside id="left" className={open ? 'left open' : 'left'} aria-label="Cases and model">
          <Whole of={find} what="The list of the model">
            <Tree find={find} done={done} />
          </Whole>
        </aside>
        <main className="middle" ref={middle}>
          <Tabs />
          <Checked />
          {(tab === 'explore' || tab === 'boards' || tab === 'model') && <Stale />}
          <Whole key={tab} of={at} what="This page">
            <Page />
          </Whole>
        </main>
        {tab === 'explore' && (
          <aside className="right" aria-label="Details">
            <Whole of={at} what="The description">
              <Details />
            </Whole>
          </aside>
        )}
      </div>
    </Named>
  )
}

interface TopProps {
  find: string
  setFind: (text: string) => void
  toggle: () => void
  open: boolean
  done: () => void
}
function Top({ find, setFind, toggle, open, done }: TopProps) {
  const { project } = useWorkspace()
  const { data: changes } = useChanges('HEAD')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        input.current?.focus()
      }
    }
    document.addEventListener('keydown', focus)
    return () => document.removeEventListener('keydown', focus)
  }, [])
  const keys = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') done()
    if (event.key === 'Enter') document.querySelector<HTMLElement>('#left a.item, #left button.item')?.click()
  }
  const files = changes?.files.length ?? 0
  return (
    <header className="top">
      <button className="btn menu" aria-expanded={open} aria-controls="left" onClick={toggle}>
        Browse
      </button>
      <strong>{project.name}</strong>
      <input ref={input} type="search" className="find" placeholder="Search the model  Ctrl K" aria-label="Search the model" value={find} onChange={(event) => setFind(event.target.value)} onKeyDown={keys} />
      <span className="grow" />
      <Solving />
      <SolveAll />
      {files > 0 && (
        <a className="btn count" href={link('review')}>
          {files} {files === 1 ? 'file' : 'files'} changed
        </a>
      )}
    </header>
  )
}

/** The pages that few readers need, behind a menu. */
const REST: Tab[] = ['model', 'sql']

function Tabs() {
  const { place, chosen } = useWorkspace()
  const rest = REST.includes(place.tab)
  const to = (tab: Tab, more: object = {}) => (
    <a key={tab} href={back(tab, chosen)} aria-current={place.tab === tab ? 'page' : undefined} {...more}>
      {TABS[tab]}
    </a>
  )
  return (
    <nav className="tabs" aria-label="Pages">
      {(Object.keys(TABS) as Tab[]).filter((tab) => !REST.includes(tab)).map((tab) => to(tab))}
      <Menu className={rest ? 'on' : undefined} button={`${rest ? TABS[place.tab] : 'More'} ▾`} name="More pages">
        {(close) => REST.map((tab) => to(tab, { onClick: close }))}
      </Menu>
    </nav>
  )
}

/** The solve that is under way, on every tab. */
function Solving() {
  const { data: jobs = [] } = useJobs()
  const open = jobs.filter(waiting)
  const running = open.find((job) => job.state === 'running')
  if (!running) return null
  return (
    <span className="note solving" role="status">
      <span className="busy" aria-hidden="true" />
      Solving {running.label}, {took(running.started!, null)}
      {open.length > 1 && `, ${open.length - 1} waiting`}
    </span>
  )
}

/** Says that the server has stopped answering, over whatever is on screen. */
function Away() {
  if (!useSilent()) return null
  return (
    <div className="away" role="status">
      <span className="busy" aria-hidden="true" />
      The server does not answer. What you see may be out of date, and changes are not saved. This page asks again until it is back.
    </div>
  )
}

/** What `workbench check` finds, on every tab, because a run of a broken project is about something else. */
function Checked() {
  const { data } = useCheck()
  if (!data?.length) return null
  return <Problems error={data.map(({ problem, scenarios }) => problem + (scenarios.length ? ` (in ${scenarios.join(', ')})` : '')).join('\n')} />
}

if (!window.location.hash) go(link('boards'), true)
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Away />
      <Whole of={null} what="The page" className="whole">
        <WorkspaceProvider>
          <App />
        </WorkspaceProvider>
      </Whole>
    </QueryClientProvider>
  </StrictMode>,
)
