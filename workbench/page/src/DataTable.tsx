import { Fragment, useMemo, useState, type ReactNode } from 'react'

import type { Cell, Labels, Row, Table, Tile } from './api'
import { heading } from './chart'
import { label, printer } from './format'
import { stepOf } from './steps'

const FIRST = 50

/** A table that scrolls on its own, so that the page does not. */
export function Grid({ head, text = [], label, children }: { head: ReactNode[]; /** The columns of text, by their place. */ text?: number[]; label: string; children: ReactNode }) {
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="grid">
        <thead>
          <tr>
            {head.map((one, at) => (
              <th key={at} className={text.includes(at) ? 'text' : undefined}>
                {one}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

/** Rows as they come, numbers to the right, the first fifty until the reader asks for the rest. */
export function DataTable({ table, caption }: { table: Table; caption?: string }) {
  const [all, setAll] = useState(false)
  const columns = Object.entries(table.columns)
  const printers = useMemo(
    () => Object.fromEntries(Object.entries(table.columns).map(([name, kind]) => [name, printer(table.rows, name, kind)])),
    [table],
  )
  if (table.rows.length === 0) return <p className="note">No row.</p>
  const shown = all ? table.rows : table.rows.slice(0, FIRST)
  return (
    <>
      <Grid head={columns.map(([name]) => name)} text={columns.flatMap(([, kind], at) => (kind === 'number' ? [] : [at]))} label={caption ?? 'Table'}>
        {shown.map((row, at) => (
          <tr key={at}>
            {columns.map(([name, kind]) => (
              <td key={name} className={kind === 'number' ? undefined : 'text'}>
                {(printers[name] ?? label)(row[name] ?? null)}
              </td>
            ))}
          </tr>
        ))}
      </Grid>
      {table.rows.length > shown.length && (
        <button className="plain" onClick={() => setAll(true)}>
          Show all {table.rows.length} rows
        </button>
      )}
    </>
  )
}

/**
 * The numbers of a tile laid out as its chart is: what runs across in columns, and what colour tells apart in rows.
 *
 * A tile of a view has its rows as they come, because a view says itself how it wants to be read. So has a duration
 * curve, in which every number lasts for another time.
 */
export function Pivot({ tile, table, labels }: { tile: Tile; table: Table; labels: Labels }) {
  const print = useMemo(() => printer(table.rows, 'value', 'number'), [table])
  if (tile.show === null || tile.duration) return <DataTable table={table} caption={tile.title} />
  if (table.rows.length === 0) return <p className="note">There is no row for this selection.</p>
  const down = tile.mark === 'cells' ? tile.y : tile.color
  const of = (column: string | null): Cell[] => {
    if (column === null) return [null]
    const present = new Set(table.rows.map((row) => row[column] ?? null))
    const known = labels[column]?.filter((one) => present.has(one))
    return known?.length ? known : [...present].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1))
  }
  const place = (row: Row) => JSON.stringify([tile.facet, down, tile.x].map((column) => (column === null ? null : (row[column] ?? null))))
  const cells = new Map(table.rows.map((row) => [place(row), row.value ?? null]))
  const across = of(tile.x)
  return (
    <>
      {of(tile.facet).map((panel) => (
        <Fragment key={String(panel)}>
          {tile.facet !== null && <h3>{heading(tile.facet, { [tile.facet]: panel }, tile)}</h3>}
          <Grid head={[down ?? '', ...across.map((one) => (tile.x === null ? 'value' : label(one, stepOf(tile, tile.x))))]} label={tile.title}>
            {of(down).map((one) => (
              <tr key={String(one)}>
                <th scope="row">{down === null ? '' : label(one, stepOf(tile, down))}</th>
                {across.map((x) => (
                  <td key={String(x)}>{print(cells.get(JSON.stringify([panel, one, x])) ?? null)}</td>
                ))}
              </tr>
            ))}
          </Grid>
        </Fragment>
      ))}
    </>
  )
}
