/** Where the reader is, kept after the `#`, so that a link carries the page and what was chosen on it. */
import { useSyncExternalStore } from 'react'

export interface Route {
  page: string
  name: string
  chosen: URLSearchParams
}

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash)
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?')
  const [page = '', name = ''] = path.split('/')
  return { page: page || 'scenarios', name: decodeURIComponent(name), chosen: new URLSearchParams(query) }
}

export function link(page: string, name = '', chosen: Record<string, string> | URLSearchParams = {}): string {
  const query = new URLSearchParams(chosen).toString()
  return `#/${page}${name && `/${encodeURIComponent(name)}`}${query && `?${query}`}`
}

/** Change what is chosen on this page without adding a step to the browser's history. */
export function choose(route: Route, chosen: Record<string, string> | URLSearchParams): void {
  window.location.replace(link(route.page, route.name, chosen))
}
