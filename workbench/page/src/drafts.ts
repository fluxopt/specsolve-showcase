/** What was changed in the page and is in no file yet. It outlives a look at another tab, and closing the page asks first. */
import { useState } from 'react'

export interface Unsaved {
  /** The file as it was when it was read, to say so when it is saved, or `null` where there was none. */
  digest: string | null
}

export const drafts = new Map<string, Unsaved>()
window.addEventListener('beforeunload', (event) => drafts.size > 0 && event.preventDefault())

/** The draft of one file, and what replaces it. */
export function useDraft<D extends Unsaved>(file: string) {
  const [draft, setDraft] = useState((drafts.get(file) as D | undefined) ?? null)
  const change = (next: D | null) => {
    if (next) drafts.set(file, next)
    else drafts.delete(file)
    setDraft(next)
  }
  return [draft, change] as const
}
