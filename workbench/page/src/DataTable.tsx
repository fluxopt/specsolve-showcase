import { useMemo, useState } from 'react'

import type { Table } from './api'
import { label, printer } from './format'

const FIRST = 50

/** Rows as they come, numbers to the right, the first fifty until the reader asks for the rest. */
export function DataTable({ table, caption }: { table: Table; caption?: string }) {
  const [all, setAll] = useState(false)
  const columns = Object.entries(table.columns)
  const printers = useMemo(
    () => Object.fromEntries(Object.entries(table.columns).map(([name, kind]) => [name, printer(table.rows, name, kind)])),
    [table],
  )
  if (table.rows.length === 0) return <p className="muted">No row.</p>
  const shown = all ? table.rows : table.rows.slice(0, FIRST)
  return (
    <>
      <div className="table-wrap" tabIndex={0} role="region" aria-label={caption ?? 'Table'}>
        <table>
          <thead>
            <tr>
              {columns.map(([name, kind]) => (
                <th key={name} className={kind === 'number' ? 'number' : undefined}>
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, at) => (
              <tr key={at}>
                {columns.map(([name, kind]) => (
                  <td key={name} className={kind === 'number' ? 'number' : undefined}>
                    {(printers[name] ?? label)(row[name] ?? null)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.rows.length > shown.length && (
        <button className="link" onClick={() => setAll(true)}>
          Show all {table.rows.length} rows
        </button>
      )}
    </>
  )
}
