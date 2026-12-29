import katex from 'katex'
import 'katex/dist/katex.min.css'
import { Marked, type MarkedExtension } from 'marked'
import { useMemo } from 'react'

const tex = (source: string, displayMode: boolean) => katex.renderToString(source, { displayMode, throwOnError: false })
const escaped = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/**
 * mathspec's Markdown as HTML: `` $`…`$ `` inline and ```` ```math ```` blocks through KaTeX.
 *
 * A spec's descriptions reach this text verbatim, and a spec may be someone else's file, so raw HTML is shown as text
 * and a link as its words alone.
 */
const SPEC: MarkedExtension = {
  extensions: [
    {
      name: 'inlineMath',
      level: 'inline',
      start: (src: string) => src.indexOf('$`'),
      tokenizer(src: string) {
        const found = /^\$`([^`]+)`\$/.exec(src)
        return found ? { type: 'inlineMath', raw: found[0], text: found[1] } : undefined
      },
      renderer: (token) => tex(token.text as string, false),
    },
  ],
  renderer: {
    code: ({ text, lang }) => (lang === 'math' ? tex(text, true) : false),
    html: ({ text }) => escaped(text),
    link({ tokens }) {
      return this.parser.parseInline(tokens)
    },
    image: ({ text }) => escaped(text),
  },
}
const markdown = new Marked(SPEC)

/** What somebody wrote on a board: the same, but that a link leads where it says, and a heading is under that of the page. */
const words = new Marked(SPEC, {
  renderer: {
    heading({ tokens, depth }) {
      const tag = `h${globalThis.Math.min(depth + 1, 6)}`
      return `<${tag}>${this.parser.parseInline(tokens)}</${tag}>`
    },
    link({ href, tokens }) {
      const said = this.parser.parseInline(tokens)
      if (href.startsWith('#/')) return `<a href="${escaped(href)}">${said}</a>`
      return /^https?:\/\//i.test(href) ? `<a href="${escaped(href)}" target="_blank" rel="noopener noreferrer">${said}</a>` : said
    },
  },
})

/** One line of maths, cut where it may break: the side it stands on is narrow, and what it holds for has its own line. */
export function Tex({ source }: { source: string }) {
  const lines = useMemo(() => source.split(' \\qquad ').map((line) => tex(`\\displaystyle ${line}`, false)), [source])
  return (
    <div className="math">
      {lines.map((line) => (
        <div key={line} dangerouslySetInnerHTML={{ __html: line }} />
      ))}
    </div>
  )
}

export default function Math({ markdown: source }: { markdown: string }) {
  const body = useMemo(() => ({ __html: markdown.parse(source) as string }), [source])
  return <div className="math" dangerouslySetInnerHTML={body} />
}

export function Words({ markdown: source }: { markdown: string }) {
  const body = useMemo(() => ({ __html: words.parse(source) as string }), [source])
  return <div className="words" dangerouslySetInnerHTML={body} />
}
