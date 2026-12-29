/** The small pieces every page is made of. */
import { useState, type ReactNode } from 'react'

import type { Status } from './api'

/** What went wrong, in the server's own words, one problem per line. */
export function Problems({ error }: { error: unknown }) {
  const lines = (error instanceof Error ? error.message : String(error)).split('\n')
  return (
    <div className="problems" role="alert">
      {lines.map((line, at) => (
        <div key={at}>{line}</div>
      ))}
    </div>
  )
}

const TONES = { good: '✓', warning: '!', critical: '✕', quiet: '○' }

/** A state as an icon and a word, so that colour is never the only sign of it. */
export function Badge({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <span className={`badge ${tone}`}>
      <span className="icon" aria-hidden="true">
        {TONES[tone]}
      </span>
      {children}
    </span>
  )
}

export function Ended({ status }: { status: string }) {
  return <Badge tone={status === 'optimal' ? 'good' : 'critical'}>{status}</Badge>
}

export function Standing({ status }: { status: Status }) {
  if (status.state === 'refused') return <Badge tone="critical">cannot run</Badge>
  if (status.state === 'unsolved') return <Badge tone="quiet">not solved yet</Badge>
  if (status.state === 'changed') return <Badge tone="warning">changed since it was solved</Badge>
  return <Ended status={status.status ?? ''} />
}

/** Text to take into a file, with a button that copies it. */
export function Snippet({ file, text }: { file: string; text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="snippet">
      <div className="snippet-head">
        <code>{file}</code>
        <button className="link" onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true))}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{text}</pre>
    </div>
  )
}

export function Tabs<T extends string>({ of, on, pick, name }: { of: readonly T[]; on: T; pick: (one: T) => void; name: string }) {
  return (
    <div className="segmented" role="group" aria-label={name}>
      {of.map((one) => (
        <button key={one} aria-pressed={one === on} onClick={() => pick(one)}>
          {one}
        </button>
      ))}
    </div>
  )
}
