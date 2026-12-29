/** What was changed in the page and is in no file yet. It outlives a look at another tab, and closing the page asks first. */
import { useState } from 'react'

export interface Unsaved {
  /** The file as it was when it was read, to say so when it is saved, or `null` where there was none. */
  digest: string | null
  /** The steps that led here, of a draft that keeps them. Without any it is what the file says. */
  past?: readonly unknown[]
}

export const drafts = new Map<string, Unsaved>()
window.addEventListener('beforeunload', (event) => [...drafts.values()].some(({ past }) => past?.length !== 0) && event.preventDefault())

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

/** A draft that is taken back and done again step by step. */
export interface Stepped<S> extends Unsaved {
  past: S[]
  now: S
  next: S[]
  /** What the last step was of, where more of the same belongs to it: the letters typed into one field are one step. */
  of: string | null
}

/** One step on. What is put back as it was before the step is no step. */
export function stepped<S>({ digest, past, now: last, of: before }: Stepped<S>, now: S, of: string | null): Stepped<S> {
  const steps = of !== null && of === before ? past : [...past, last]
  return JSON.stringify(steps.at(-1)) === JSON.stringify(now) ? { digest, past: steps.slice(0, -1), now: steps.at(-1)!, next: [], of: null } : { digest, past: steps, now, next: [], of }
}

export const undone = <S>({ digest, past, now, next }: Stepped<S>): Stepped<S> =>
  past.length ? { digest, past: past.slice(0, -1), now: past.at(-1)!, next: [now, ...next], of: null } : { digest, past, now, next, of: null }

export const redone = <S>({ digest, past, now, next }: Stepped<S>): Stepped<S> =>
  next.length ? { digest, past: [...past, now], now: next[0]!, next: next.slice(1), of: null } : { digest, past, now, next, of: null }
