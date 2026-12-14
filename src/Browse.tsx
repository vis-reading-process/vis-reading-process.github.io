import { useMemo, useState } from 'react'
import { nClicks, pct, secs, type Dataset, type Trial } from './data'
import { clickInfos, GROUP_OF, GROUPS, type ElementsFile, type HitsFile } from './elements'

type By = 'item' | 'participant'
type Sort = 'vlat' | 'calvi' | 'sgl' | 'clicks' | 'ok' | 'order'

export interface BrowseProps {
  data: Dataset
  els: ElementsFile
  hits: HitsFile
  ci: number
  pid: string | null
  onOpen: (chart: string, p: string, k: number | null) => void
  onNav: (n: { chart?: string; p?: string | null }) => void
}

/** Every trace as a strip of colored clicks: all participants for one item, or all items for one participant. */
export function Browse({ data, els, hits, ci, pid, onOpen, onNav }: BrowseProps) {
  const [by, setBy] = useState<By>('item')
  const [sort, setSort] = useState<Sort>('vlat')
  const [filter, setFilter] = useState<'all' | 'correct' | 'wrong'>('all')
  const chart = data.charts[ci]
  const pIndex = Math.max(0, data.participants.findIndex((q) => q.id === pid))
  const person = data.participants[pIndex]

  const rows = useMemo(() => {
    let rs = data.trials.map((t, i) => ({ t, i })).filter(({ t }) => (by === 'item' ? t.c === ci : t.p === pIndex))
    if (filter !== 'all') rs = rs.filter(({ t }) => (filter === 'correct') === t.ok)
    const key = ({ t }: { t: Trial }): number => {
      const q = data.participants[t.p]
      switch (sort) {
        case 'vlat': return -(q.vlat ?? -1)
        case 'calvi': return -(q.calvi ?? -1)
        case 'sgl': return -(q.sgl ?? -1)
        case 'clicks': return -nClicks(t)
        case 'ok': return t.ok ? 0 : 1
        case 'order': return by === 'participant' ? t.order : t.c
      }
    }
    return rs.sort((a, b) => key(a) - key(b))
  }, [data, by, ci, pIndex, filter, sort])

  const stats = useMemo(() => {
    const per = GROUPS.map((g) => ({ g, n: 0 }))
    let total = 0
    for (const { t, i } of rows) {
      for (const c of clickInfos(t, els[data.charts[t.c].id], hits[i])) {
        per.find((x) => x.g.key === c.group)!.n++
        total++
      }
    }
    return { per, total }
  }, [rows, els, hits, data])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <div className="flex rounded-md bg-zinc-100 p-0.5 text-xs">
          {(['item', 'participant'] as const).map((b) => (
            <button key={b} onClick={() => setBy(b)} className={`rounded px-2.5 py-1 ${by === b ? 'bg-white font-medium shadow-sm' : 'text-zinc-500'}`}>
              {b === 'item' ? 'All participants on one item' : 'All items for one participant'}
            </button>
          ))}
        </div>
        {by === 'item' ? (
          <select value={chart.id} onChange={(e) => onNav({ chart: e.target.value })} className="rounded-md border border-zinc-200 bg-white px-2 py-1">
            {data.charts.map((c) => (
              <option key={c.id} value={c.id}>{c.id}</option>
            ))}
          </select>
        ) : (
          <select value={person.id} onChange={(e) => onNav({ p: e.target.value })} className="rounded-md border border-zinc-200 bg-white px-2 py-1 font-mono text-xs">
            {data.participants.map((q) => (
              <option key={q.id} value={q.id}>
                {q.id} · VLAT {pct(q.vlat)} · CALVI {pct(q.calvi)}
              </option>
            ))}
          </select>
        )}
        <label className="flex items-center gap-1.5 text-xs text-zinc-500">
          sort
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="rounded-md border border-zinc-200 bg-white px-1.5 py-1">
            <option value="vlat">VLAT score</option>
            <option value="calvi">CALVI score</option>
            <option value="sgl">SGL self-rating</option>
            <option value="clicks">clicks</option>
            <option value="ok">correct first</option>
            <option value="order">{by === 'participant' ? 'order seen' : 'item'}</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-zinc-500">
          show
          <select value={filter} onChange={(e) => setFilter(e.target.value as never)} className="rounded-md border border-zinc-200 bg-white px-1.5 py-1">
            <option value="all">all</option>
            <option value="correct">correct</option>
            <option value="wrong">wrong / skip / timeout</option>
          </select>
        </label>
        <span className="text-xs text-zinc-400">{rows.length} traces · {stats.total.toLocaleString()} clicks</span>
      </div>

      <Legend per={stats.per} total={stats.total} />

      <div className="overflow-hidden rounded-lg bg-white ring-1 ring-zinc-200">
        {rows.map(({ t, i }) => {
          const c = data.charts[t.c]
          const q = data.participants[t.p]
          const infos = clickInfos(t, els[c.id], hits[i])
          return (
            <div key={i} className="flex items-center gap-3 border-b border-zinc-100 px-3 py-1.5 last:border-0 hover:bg-zinc-50">
              <button onClick={() => onOpen(c.id, q.id, null)} className="w-56 shrink-0 text-left" title="Open in replay">
                <div className="truncate text-[12px] font-medium text-zinc-800">{by === 'item' ? <span className="font-mono text-[11px]">{q.id.slice(0, 12)}</span> : c.id}</div>
                <div className="flex gap-2 text-[10.5px] text-zinc-500">
                  <span className={t.ok ? 'text-emerald-700' : t.status === 'answered' ? 'text-red-700' : ''}>
                    {t.ok ? '✓' : t.status === 'answered' ? '✗' : '–'} {t.answer.length > 18 ? t.answer.slice(0, 17) + '…' : t.answer}
                  </span>
                  <span>{secs(t.dur)}</span>
                  {by === 'item' && <span>V {pct(q.vlat)} · C {pct(q.calvi)}</span>}
                  {by === 'participant' && <span>#{t.order + 1}</span>}
                </div>
              </button>
              <div className="flex min-w-0 flex-1 flex-wrap gap-[2px]">
                {infos.length === 0 && <span className="text-[11px] text-zinc-300">no clicks</span>}
                {infos.map((ci) => (
                  <button
                    key={ci.i}
                    onClick={() => onOpen(c.id, q.id, ci.i + 1)}
                    title={`#${ci.i + 1} ${ci.near ? 'near ' : ''}${ci.el?.label ?? ci.where}`}
                    className="h-3.5 w-3.5 rounded-[3px] hover:ring-2 hover:ring-zinc-800"
                    style={{ background: GROUP_OF[ci.group].color, opacity: ci.near ? 0.45 : 1 }}
                  />
                ))}
              </div>
              <span className="w-8 shrink-0 text-right font-mono text-[11px] text-zinc-400">{nClicks(t)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Legend({ per, total }: { per: { g: (typeof GROUPS)[number]; n: number }[]; total: number }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600">
      {per.map(({ g, n }) => (
        <span key={g.key} className="flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-[3px]" style={{ background: g.color }} />
          {g.label}
          <span className="font-mono text-zinc-400">{total ? pct(n / total) : '—'}</span>
        </span>
      ))}
      <span className="flex items-center gap-1.5 text-zinc-400">
        <span className="h-3 w-3 rounded-[3px] bg-zinc-500 opacity-45" /> faded = click on empty space near that element
      </span>
    </div>
  )
}
