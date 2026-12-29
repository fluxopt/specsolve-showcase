/** Where the reader is, kept after the `#`: a link has the tab and all that was chosen on it, and Back undoes a choice. */
import { useSyncExternalStore } from 'react'

export const TABS = { boards: 'Boards', explore: 'Explore', review: 'Review', model: 'Model', sql: 'SQL' } as const
export type Tab = keyof typeof TABS
export interface Place {
  tab: Tab
  name: string
  asked: URLSearchParams
}
type Asked = URLSearchParams | Record<string, string | string[]>

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

/** The last place on each tab, so that a tab opens where it was left. */
const left = new Map<Tab, Place>()

export function usePlace(): Place {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash)
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?')
  const [tab = '', name = ''] = path.split('/')
  const place = { tab: tab in TABS ? (tab as Tab) : 'boards', name: decodeURIComponent(name), asked: new URLSearchParams(query) }
  left.set(place.tab, place)
  return place
}

export function link(tab: Tab, name = '', asked: Asked = {}): string {
  const query = asked instanceof URLSearchParams ? asked : params(asked)
  return `#/${tab}${name && `/${encodeURIComponent(name)}`}${query.size ? `?${query}` : ''}`
}

/** *asked* as parameters, a list as one for each of its labels. */
export function params(asked: Record<string, string | string[]>): URLSearchParams {
  return new URLSearchParams(Object.entries(asked).flatMap(([key, some]) => [some].flat().map((one) => [key, one])))
}

/** The parameters of *asked* with *key* saying *some*, and nothing where *some* is empty. */
export function said(asked: URLSearchParams, key: string, some: string[]): URLSearchParams {
  const next = new URLSearchParams(asked)
  next.delete(key)
  for (const one of some) next.append(key, one)
  return next
}

/** Another tab as it was left, with the *cases* that are ticked now, or with its own where none was. */
export function back(tab: Tab, cases: string[]): string {
  const was = left.get(tab)
  return link(tab, was?.name, said(was?.asked ?? new URLSearchParams(), 'case', cases))
}

/** Go to a place. *quietly* leaves no step in the browser's history, as a slider should. */
export function go(to: string, quietly = false): void {
  if (quietly) window.location.replace(to)
  else window.location.hash = to
}
