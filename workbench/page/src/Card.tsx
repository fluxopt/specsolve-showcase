import { useState } from 'react'

import type { Labels, Table, Tile } from './api'
import { TileChart } from './chart'
import { DataTable } from './DataTable'
import { Problems, Tabs } from './parts'

/** One tile of a dashboard: its chart, with the numbers behind it one click away, or the problem it has. */
export function Card({ tile, labels }: { tile: Tile & ({ problem: string } | Table); labels: Labels }) {
  const [as, setAs] = useState<'chart' | 'table'>('chart')
  const wide = tile.facet !== null || tile.mark === 'table'
  return (
    <section className={wide ? 'card wide' : 'card'} aria-label={tile.title}>
      <header>
        <h2>{tile.title}</h2>
        {tile.mark !== 'table' && 'rows' in tile && <Tabs of={['chart', 'table'] as const} on={as} pick={setAs} name={`${tile.title} as`} />}
      </header>
      {tile.description && <p className="muted small">{tile.description}</p>}
      {'problem' in tile ? (
        <Problems error={tile.problem} />
      ) : tile.mark === 'table' || as === 'table' ? (
        <DataTable table={tile} caption={tile.title} />
      ) : (
        <TileChart tile={tile} table={tile} labels={labels} />
      )}
    </section>
  )
}
