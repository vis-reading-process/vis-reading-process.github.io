import { useCallback, useEffect, useMemo, useState } from 'react'
import { AggregateView } from './AggregateView'
import { Browse } from './Browse'
import { loadDataset, nClicks, pct, type Dataset } from './data'
import { loadElements, type ElementsFile, type HitsFile } from './elements'
import { Replay } from './Replay'

type Mode = 'replay' | 'browse' | 'aggregate'
export type FlowLayout = 'chart' | 'tree' | 'paths'
interface Nav {
  chart: string | null
  mode: Mode
  p: string | null
  k: number | null
  agg: boolean // replay page: "All participants · transitions" instead of one trace
  layout: FlowLayout
  path: string[] // path tree: the prefix it is re-rooted on
  node: string | null // transition graphs: the focused element
}
export type NavPatch = Partial<Omit<Nav, 'mode'>>
const PATH_SEP = ' > '

/**
 * Hash state: #/<chartId>/<mode>?p=<participantId>&k=<click>
 * plus, for the transitions view on the replay page: &v=transitions&layout=chart|tree|paths&node=<element>&path=<el1 > el2 > ...>
 */
function readHash(): Nav {
  const m = /^#\/([^/?]*)(?:\/(replay|browse|aggregate))?(?:\?(.*))?/.exec(window.location.hash)
  const q = new URLSearchParams(m?.[3] ?? '')
  const k = q.get('k')
  const layout = q.get('layout')
  return {
    chart: m?.[1] ? decodeURIComponent(m[1]) : null,
    mode: (m?.[2] as Mode) ?? 'replay',
    p: q.get('p'),
    k: k == null ? null : +k,
    agg: q.get('v') === 'transitions',
    layout: layout === 'tree' || layout === 'paths' ? layout : 'chart',
    path: q.get('path')?.split(PATH_SEP).filter(Boolean) ?? [],
    node: q.get('node'),
  }
}
function writeHash(n: Nav) {
  const q = new URLSearchParams()
  if (n.p) q.set('p', n.p)
  if (n.mode === 'replay' && n.agg) {
    q.set('v', 'transitions')
    q.set('layout', n.layout)
    if (n.layout === 'paths' && n.path.length) q.set('path', n.path.join(PATH_SEP))
    if (n.layout !== 'paths' && n.node) q.set('node', n.node)
  } else if (n.k != null) q.set('k', String(n.k))
  const qs = q.toString()
  return `#/${n.chart ?? ''}/${n.mode}${qs ? `?${qs}` : ''}`
}

export function App() {
  const [data, setData] = useState<Dataset | null>(null)
  const [elData, setElData] = useState<{ els: ElementsFile; hits: HitsFile } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [nav, setNav] = useState(readHash)

  useEffect(() => {
    loadDataset().then(setData, (e: Error) => setErr(e.message))
    loadElements().then(setElData, (e: Error) => setErr(e.message))
  }, [])
  useEffect(() => {
    const on = () => setNav(readHash())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  // keep the URL shareable without stacking a history entry per click step
  useEffect(() => {
    const h = writeHash(nav)
    if (h !== window.location.hash) history.replaceState(null, '', h)
  }, [nav])

  // element labels are per chart, so a new chart drops the focused node and the path-tree prefix
  const go = useCallback(
    (n: Partial<Nav>) =>
      setNav((cur) => ({ ...cur, ...(n.chart != null && n.chart !== cur.chart ? { path: [], node: null } : {}), ...n })),
    [],
  )

  const stats = useMemo(() => {
    if (!data) return []
    return data.charts.map((_, ci) => {
      const ts = data.trials.filter((t) => t.c === ci)
      const clicks = ts.map(nClicks).sort((a, b) => a - b)
      return { n: ts.length, acc: ts.filter((t) => t.ok).length / ts.length, medClicks: clicks[clicks.length >> 1] }
    })
  }, [data])

  if (err) return <div className="p-8 font-mono text-sm text-red-700">{err}</div>
  if (!data || !elData) return <div className="p-8 text-sm text-zinc-500">Loading Chang 2025 data…</div>

  const ci = Math.max(0, data.charts.findIndex((c) => c.id === nav.chart))
  const chart = data.charts[ci]

  return (
    <div className="flex h-screen flex-col bg-zinc-50 text-zinc-900">
      <header className="flex flex-wrap items-center gap-3 border-b border-zinc-200 bg-white px-4 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">chang2025</span>
        <div className="text-[15px] font-semibold">BubbleView click traces</div>
        <div className="flex rounded-md bg-zinc-100 p-0.5 text-sm">
          {(
            [
              ['replay', 'Replay a trace'],
              ['browse', 'All traces'],
              ['aggregate', 'Attention maps'],
            ] as const
          ).map(([m, label]) => (
            <button key={m} onClick={() => go({ mode: m, chart: chart.id })} className={`rounded px-3 py-1 ${nav.mode === m ? 'bg-white font-medium shadow-sm' : 'text-zinc-500 hover:text-zinc-800'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="ml-auto text-xs text-zinc-500">
          Chang et al., IEEE VIS 2025 ·{' '}
          <a className="underline hover:text-zinc-800" href={data.source.arxiv} target="_blank" rel="noreferrer">
            arXiv
          </a>{' '}
          ·{' '}
          <a className="underline hover:text-zinc-800" href={data.source.osf} target="_blank" rel="noreferrer">
            OSF
          </a>{' '}
          · {data.participants.length} participants · {data.trials.reduce((s, t) => s + nClicks(t), 0).toLocaleString()} clicks
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="w-60 shrink-0 overflow-y-auto border-r border-zinc-200 bg-white py-2">
          {(['VLAT', 'CALVI'] as const).map((test) => (
            <div key={test} className="mb-2">
              <div className="flex justify-between px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                <span>{test === 'VLAT' ? 'mini-VLAT' : 'CALVI (abridged)'}</span>
                <span>acc · med clicks</span>
              </div>
              {data.charts.map((c, i) =>
                c.test !== test ? null : (
                  <button
                    key={c.id}
                    onClick={() => go({ chart: c.id, k: null })}
                    title={c.question}
                    className={`flex w-full items-center gap-2 px-3 py-1 text-left text-[13px] ${i === ci ? 'bg-sky-50 font-medium text-sky-900' : 'hover:bg-zinc-50'}`}
                  >
                    <span className="flex-1 truncate">{c.id.replace(/-(VLAT|CALVI)$/, '')}</span>
                    <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                      {pct(stats[i].acc)} · {stats[i].medClicks}
                    </span>
                  </button>
                ),
              )}
            </div>
          ))}
          <p className="border-t border-zinc-100 px-3 pt-2 text-[11px] leading-snug text-zinc-400">
            {data.source.notes}
          </p>
        </nav>

        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          <div className={`mb-3 ${nav.mode === 'aggregate' ? '' : 'hidden'}`}>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              {chart.id} · {chart.w}×{chart.h}px · {stats[ci].n} trials · {pct(stats[ci].acc)} correct
            </div>
            <div className="mt-0.5 text-[15px] font-medium">{chart.question}</div>
            <div className="mt-1 flex flex-wrap gap-1.5 text-xs">
              {chart.options.map((o) => (
                <span key={o} className={`rounded px-1.5 py-0.5 ring-1 ring-inset ${o === chart.correct ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-white text-zinc-600 ring-zinc-200'}`}>
                  {o === chart.correct ? '✓ ' : ''}
                  {o}
                </span>
              ))}
            </div>
          </div>
          {nav.mode === 'aggregate' && <AggregateView data={data} ci={ci} />}
          {nav.mode === 'replay' && <Replay data={data} els={elData.els} hits={elData.hits} ci={ci} pid={nav.p} step={nav.k} onNav={go}
              agg={nav.agg} layout={nav.layout} path={nav.path} node={nav.node} />}
          {nav.mode === 'browse' && (
            <Browse data={data} els={elData.els} hits={elData.hits} ci={ci} pid={nav.p} onNav={go} onOpen={(chart, p, k) => go({ mode: 'replay', chart, p, k })} />
          )}
        </main>
      </div>
    </div>
  )
}
