import { useEffect, useMemo, useRef, useState } from 'react'
import type { FlowLayout, NavPatch } from './App'
import { FlowView } from './Flow'
import { bubbleR, nClicks, pct, secs, type Dataset, type Trial } from './data'
import {
  clickInfos, GROUP_OF, GROUPS, groupOf, hexRGB, idAt, maskURL, runs, useRaster,
  type ChartEls, type ClickInfo, type ElementsFile, type HitsFile,
} from './elements'

type View = 'seen' | 'clear' | 'elements'

export interface ReplayProps {
  data: Dataset
  els: ElementsFile
  hits: HitsFile
  ci: number
  pid: string | null
  step: number | null
  onNav: (n: NavPatch) => void
  agg: boolean
  layout: FlowLayout
  path: string[]
  node: string | null
}

/** One participant x one item: step through the clicks and see what was revealed and what each click was on. */
export function Replay({ data, els, hits, ci, pid, step, onNav, agg, layout, path, node }: ReplayProps) {
  const chart = data.charts[ci]
  const ce = els[chart.id]
  const trials = useMemo(() => data.trials.map((t, i) => ({ t, i })).filter(({ t }) => t.c === ci), [data, ci])
  const sel = trials.find(({ t }) => data.participants[t.p].id === pid) ?? trials.find(({ t }) => nClicks(t) > 0) ?? trials[0]
  const selPos = trials.indexOf(sel)
  const trial = sel.t
  const infos = useMemo(() => clickInfos(trial, ce, hits[sel.i]), [trial, ce, hits, sel.i])
  const n = infos.length
  const k = step == null ? n : Math.max(0, Math.min(n, step))
  const setK = (v: number) => onNav({ k: Math.max(0, Math.min(n, v)) })
  const p = data.participants[trial.p]

  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(4)
  const [view, setView] = useState<View>('seen')
  const [trail, setTrail] = useState(true)
  const setAgg = (v: boolean) => onNav({ agg: v })
  const gap = trial.dur && n ? trial.dur / n : 600

  useEffect(() => {
    if (!playing || k >= n) return
    const id = setTimeout(() => onNav({ k: k + 1 }), gap / speed)
    return () => clearTimeout(id)
  }, [playing, k, n, gap, speed, onNav])

  const goParticipant = (d: number) => {
    const next = trials[(selPos + d + trials.length) % trials.length]
    onNav({ p: data.participants[next.t.p].id, k: null })
  }
  const goItem = (d: number) => {
    const c = data.charts[(ci + d + data.charts.length) % data.charts.length]
    onNav({ chart: c.id, k: null })
  }

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      const map: Record<string, () => void> = {
        ArrowRight: () => { setPlaying(false); setK(k + 1) },
        ArrowLeft: () => { setPlaying(false); setK(k - 1) },
        Home: () => setK(0),
        End: () => setK(n),
        ' ': () => { if (k >= n) setK(0); setPlaying((x) => !x) },
        ArrowDown: () => goParticipant(1),
        ArrowUp: () => goParticipant(-1),
        ']': () => goItem(1),
        '[': () => goItem(-1),
        '1': () => setView('seen'),
        '2': () => setView('clear'),
        '3': () => setView('elements'),
        t: () => setAgg(!agg),
      }
      const f = map[e.key]
      if (!f) return
      e.preventDefault()
      f()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  const cur = k > 0 ? infos[k - 1] : null

  const viewToggle = (
    <div className="ml-auto flex rounded-md bg-zinc-100 p-0.5 text-xs">
      {(
        [
          ['seen', 'As seen'],
          ['clear', 'Clicks on chart'],
          ['elements', 'Element map'],
        ] as const
      ).map(([v, label]) => (
        <button key={v} onClick={() => setView(v)} className={`rounded px-2 py-0.5 ${view === v ? 'bg-white font-medium shadow-sm' : 'text-zinc-500'}`}>
          {label}
        </button>
      ))}
    </div>
  )

  return (
    <div className="flex flex-col gap-3">
      {/* navigation */}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <NavBtn onClick={() => goItem(-1)} title="previous item  [">‹</NavBtn>
        <select value={chart.id} onChange={(e) => onNav({ chart: e.target.value, k: null })} className="rounded-md border border-zinc-200 bg-white px-2 py-1">
          {data.charts.map((c) => (
            <option key={c.id} value={c.id}>{c.id}</option>
          ))}
        </select>
        <NavBtn onClick={() => goItem(1)} title="next item  ]">›</NavBtn>
        <span className="mx-1 h-5 w-px bg-zinc-200" />
        <NavBtn onClick={() => goParticipant(-1)} title="previous participant  ↑">‹</NavBtn>
        <select value={p.id} onChange={(e) => onNav({ p: e.target.value, k: null })} className="max-w-80 rounded-md border border-zinc-200 bg-white px-2 py-1 font-mono text-xs">
          {trials.map(({ t }) => {
            const q = data.participants[t.p]
            return (
              <option key={q.id} value={q.id}>
                {q.id.slice(0, 10)} · {t.ok ? '✓' : t.status === 'answered' ? '✗' : '–'} · {nClicks(t)} clicks · VLAT {pct(q.vlat)}
              </option>
            )
          })}
        </select>
        <NavBtn onClick={() => goParticipant(1)} title="next participant  ↓">›</NavBtn>
        <span className="text-xs text-zinc-400">
          {selPos + 1} / {trials.length}
        </span>
        <div className="ml-1 flex rounded-md bg-zinc-100 p-0.5 text-xs">
          {([[false, 'This participant'], [true, 'All participants · transitions']] as const).map(([v, label]) => (
            <button key={label} onClick={() => setAgg(v)} title="t" className={`rounded px-2 py-0.5 ${agg === v ? 'bg-white font-medium shadow-sm' : 'text-zinc-500'}`}>
              {label}
            </button>
          ))}
        </div>
        <span className="ml-auto text-[11px] text-zinc-400">← → step · space play · ↑ ↓ participant · [ ] item · 1 2 3 view · t transitions</span>
      </div>

      {agg ? (
        <FlowView data={data} ce={ce} hits={hits} ci={ci} layout={layout} path={path} node={node} onNav={onNav} />
      ) : (
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="flex min-w-0 flex-col gap-2">
          {/* transport */}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button
              disabled={!n}
              onClick={() => { if (k >= n) setK(0); setPlaying((x) => !(x && k < n)) }}
              className="w-16 rounded-md bg-zinc-900 px-2 py-1 text-white disabled:opacity-30"
            >
              {playing && k < n ? 'Pause' : 'Play'}
            </button>
            <NavBtn onClick={() => { setPlaying(false); setK(k - 1) }} title="previous click  ←">◀</NavBtn>
            <NavBtn onClick={() => { setPlaying(false); setK(k + 1) }} title="next click  →">▶</NavBtn>
            <input type="range" min={0} max={n} value={k} onChange={(e) => { setPlaying(false); setK(+e.target.value) }} className="w-56" />
            <span className="font-mono text-xs tabular-nums text-zinc-600">
              click {k}/{n}
              {trial.dur && n ? <span className="text-zinc-400"> · ≈{((trial.dur * k) / n / 1000).toFixed(1)} s</span> : null}
            </span>
            <select value={speed} onChange={(e) => setSpeed(+e.target.value)} className="rounded-md border border-zinc-200 bg-white px-1.5 py-1 text-xs">
              {[1, 2, 4, 8, 16].map((s) => (
                <option key={s} value={s}>{s}×</option>
              ))}
            </select>
            {viewToggle}
            <label className="flex items-center gap-1 text-xs text-zinc-600">
              <input type="checkbox" checked={trail} onChange={(e) => setTrail(e.target.checked)} /> trail
            </label>
          </div>

          <Stage chart={chart} ce={ce} trial={trial} infos={infos} k={k} view={view} trail={trail} />
          <Timeline infos={infos} k={k} trial={trial} onSeek={(v) => { setPlaying(false); setK(v) }} />
          <p className="text-[11px] leading-snug text-zinc-400">
            BubbleView: the chart was blurred and each click revealed a sharp bubble ({bubbleR(trial).toFixed(0)} px here). Clicks are ordered but untimed. Times are the trial
            duration spread evenly. No hover data exists. Elements are detected automatically (OCR, color clustering and the authors' chart segments). Check them in Element map.
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <TrialCard data={data} trial={trial} />
          <CurrentClick info={cur} n={n} />
          <Program infos={infos} k={k} onSeek={(v) => { setPlaying(false); setK(v) }} />
          <Tally infos={infos} />
          <ParticipantCard data={data} pi={trial.p} ci={ci} onItem={(id) => onNav({ chart: id, k: null })} />
        </div>
      </div>
      )}
    </div>
  )
}

function NavBtn({ onClick, title, children }: { onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button onClick={onClick} title={title} className="rounded-md bg-white px-2 py-1 text-zinc-600 ring-1 ring-zinc-200 hover:bg-zinc-50">
      {children}
    </button>
  )
}

// ---- stage -------------------------------------------------------------------

function Stage({ chart, ce, trial, infos, k, view, trail }: {
  chart: Dataset['charts'][number]; ce: ChartEls | undefined; trial: Trial; infos: ClickInfo[]; k: number; view: View; trail: boolean
}) {
  const raster = useRaster(chart.id, ce?.scale)
  const [hover, setHover] = useState<{ x: number; y: number; id: number } | null>(null)
  const R = bubbleR(trial)
  const sc = chart.w / 850
  const cur = k > 0 ? infos[k - 1] : null
  const shown = infos.slice(0, k)
  const href = `/charts/${chart.id}.png`
  const uid = `${chart.id}-${trial.p}`

  // full element map, tinted by group
  const mapURL = useMemo(() => {
    if (!raster || !ce) return null
    return maskURL(raster, (id) => {
      const g = GROUP_OF[groupOf(ce.elements[id]?.kind)]
      if (g.key === 'empty') return [161, 161, 170, 40]
      return [...hexRGB(g.color), 120] as [number, number, number, number]
    })
  }, [raster, ce])
  // highlight of the element the current click is on (and its parent, e.g. the bar under a bar-top)
  const curId = cur?.el?.id ?? -1
  const hiURL = useMemo(() => {
    if (!raster || !ce || curId < 0) return null
    const el = ce.elements[curId]
    const col = hexRGB(GROUP_OF[groupOf(el.kind)].color)
    return maskURL(raster, (id) => (id === curId ? [...col, 150] : id === el.parent ? [...col, 55] : null) as never)
  }, [raster, ce, curId])
  const hoverEl = hover && ce && hover.id >= 0 ? ce.elements[hover.id] : null

  const move = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * chart.w
    const y = ((e.clientY - r.top) / r.height) * chart.h
    setHover({ x, y, id: raster ? idAt(raster, x, y) : -1 })
  }

  return (
    <div className="relative rounded-lg bg-white p-2 ring-1 ring-zinc-200">
      <svg viewBox={`0 0 ${chart.w} ${chart.h}`} className="block max-h-[68vh] w-full" onMouseMove={move} onMouseLeave={() => setHover(null)}>
        <defs>
          <filter id={`blur-${uid}`}>
            <feGaussianBlur stdDeviation={9 * sc} />
          </filter>
          <clipPath id={`clip-${uid}`}>{cur && <circle cx={cur.x} cy={cur.y} r={R} />}</clipPath>
        </defs>
        {view === 'seen' ? (
          <>
            <image href={href} width={chart.w} height={chart.h} filter={`url(#blur-${uid})`} />
            <image href={href} width={chart.w} height={chart.h} clipPath={`url(#clip-${uid})`} />
            {trail && shown.slice(0, -1).map((c) => <circle key={c.i} cx={c.x} cy={c.y} r={R} fill="none" stroke="#338ced" strokeOpacity={0.3} strokeWidth={1.2 * sc} />)}
          </>
        ) : (
          <image href={href} width={chart.w} height={chart.h} opacity={view === 'elements' ? 0.55 : 0.8} />
        )}
        {view === 'elements' && mapURL && <image href={mapURL} width={chart.w} height={chart.h} style={{ imageRendering: 'pixelated' }} />}
        {view !== 'seen' && hiURL && <image href={hiURL} width={chart.w} height={chart.h} />}
        {view !== 'seen' && trail && shown.length > 1 && (
          <polyline points={shown.map((c) => `${c.x},${c.y}`).join(' ')} fill="none" stroke="#1757ac" strokeOpacity={0.4} strokeWidth={1.8 * sc} strokeLinejoin="round" />
        )}
        {view !== 'seen' &&
          (trail ? shown : cur ? [cur] : []).map((c) => {
            const last = c === cur
            const col = GROUP_OF[c.group].color
            return (
              <g key={c.i}>
                <circle cx={c.x} cy={c.y} r={last ? R : 5 * sc} fill={col} fillOpacity={last ? 0.12 : 0.9} stroke={last ? col : 'white'} strokeWidth={(last ? 2.5 : 1) * sc} />
                {(last || shown.length <= 40) && (
                  <text x={c.x} y={c.y - 7 * sc} textAnchor="middle" fontSize={10 * sc} fontWeight={600} fill="#18181b" stroke="white" strokeWidth={3 * sc} paintOrder="stroke">
                    {c.i + 1}
                  </text>
                )}
              </g>
            )
          })}
        {view === 'seen' && cur && <circle cx={cur.x} cy={cur.y} r={R} fill="none" stroke={GROUP_OF[cur.group].color} strokeWidth={2.5 * sc} />}
        {view === 'elements' && hoverEl && (
          <rect x={hoverEl.bbox[0]} y={hoverEl.bbox[1]} width={hoverEl.bbox[2] - hoverEl.bbox[0]} height={hoverEl.bbox[3] - hoverEl.bbox[1]} fill="none" stroke="#18181b" strokeWidth={1.5 * sc} strokeDasharray={`${4 * sc} ${3 * sc}`} />
        )}
      </svg>
      <div className="pointer-events-none absolute left-3 top-3 max-w-[80%] rounded bg-white/90 px-2 py-0.5 text-[11px] text-zinc-600 shadow-sm ring-1 ring-zinc-200">
        {hover ? (
          <>
            <span className="font-mono text-zinc-400">{Math.round(hover.x)},{Math.round(hover.y)}</span> · {hoverEl ? hoverEl.label : 'nothing'}
          </>
        ) : view === 'seen' ? (
          'Blurred chart + the bubble the participant just revealed'
        ) : view === 'elements' ? (
          'Detected elements, colored by type (hover to inspect)'
        ) : (
          'Clicks so far, colored by what they hit'
        )}
      </div>
    </div>
  )
}

// ---- timeline ----------------------------------------------------------------

function Timeline({ infos, k, trial, onSeek }: { infos: ClickInfo[]; k: number; trial: Trial; onSeek: (k: number) => void }) {
  const n = Math.max(1, infos.length)
  const Wd = 1000
  const L = 96
  const laneH = 13
  const top = 4
  const Ht = top + GROUPS.length * laneH + 16
  const X = (i: number) => L + (i / n) * (Wd - L - 24)
  const cw = Math.max(1.5, (Wd - L - 24) / n - 1.5)
  const seek = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * Wd
    onSeek(Math.max(0, Math.min(infos.length, Math.round(((x - L) / (Wd - L - 24)) * n + 0.5))))
  }
  return (
    <div className="rounded-lg bg-white px-2 py-1.5 ring-1 ring-zinc-200">
      <svg viewBox={`0 0 ${Wd} ${Ht}`} className="w-full cursor-crosshair select-none" onMouseDown={seek} onMouseMove={(e) => e.buttons === 1 && seek(e)}>
        {GROUPS.map((g, li) => (
          <g key={g.key}>
            <text x={L - 6} y={top + li * laneH + 9} fontSize={9.5} textAnchor="end" className="fill-zinc-500">
              {g.label}
            </text>
            <line x1={L} x2={Wd - 24} y1={top + li * laneH + 5.5} y2={top + li * laneH + 5.5} stroke="#f4f4f5" />
          </g>
        ))}
        {infos.map((c) => {
          const li = GROUPS.findIndex((g) => g.key === c.group)
          return (
            <rect key={c.i} x={X(c.i)} y={top + li * laneH + 1} width={cw} height={laneH - 3} rx={1.5} fill={GROUP_OF[c.group].color} fillOpacity={c.near ? 0.4 : c.i < k ? 0.95 : 0.35}>
              <title>{`#${c.i + 1} ${c.near ? 'near ' : ''}${c.el?.label ?? c.where}`}</title>
            </rect>
          )
        })}
        <g transform={`translate(${Wd - 14} ${top + GROUPS.length * laneH / 2})`}>
          <path d="M0 -6 l6 6 l-6 6 l-6 -6 z" fill={trial.ok ? '#0aac23' : trial.status === 'answered' ? '#dc3c3d' : '#a1a1aa'} />
        </g>
        <text x={L} y={Ht - 3} fontSize={9} className="fill-zinc-400">click 1</text>
        <text x={Wd - 24} y={Ht - 3} fontSize={9} textAnchor="end" className="fill-zinc-400">click {infos.length} → answer</text>
        <line x1={X(k)} x2={X(k)} y1={0} y2={Ht - 12} stroke="#0284c7" strokeWidth={1.5} />
      </svg>
    </div>
  )
}

// ---- side panels ---------------------------------------------------------------

function TrialCard({ data, trial }: { data: Dataset; trial: Trial }) {
  const chart = data.charts[trial.c]
  const p = data.participants[trial.p]
  return (
    <div className="rounded-lg bg-white p-3 text-sm ring-1 ring-zinc-200">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
        {chart.test} · trial #{trial.order + 1} · {secs(trial.dur)}
      </div>
      <div className="mt-1 font-medium leading-snug">{chart.question}</div>
      <div className="mt-2 flex flex-wrap gap-1 text-xs">
        {chart.options.map((o) => {
          const picked = o === trial.answer
          const right = o === chart.correct
          return (
            <span key={o} className={`rounded px-1.5 py-0.5 ring-1 ring-inset ${picked ? (right ? 'bg-emerald-600 text-white ring-emerald-600' : 'bg-red-600 text-white ring-red-600') : right ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-white text-zinc-600 ring-zinc-200'}`}>
              {picked ? '● ' : ''}
              {o}
              {right ? ' ✓' : ''}
            </span>
          )
        })}
        {trial.status !== 'answered' && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600">{trial.status}</span>}
      </div>
      <div className="mt-2 font-mono text-[11px] text-zinc-500">
        {p.id} · VLAT {pct(p.vlat)} · CALVI {pct(p.calvi)} · SGL {pct(p.sgl)}
      </div>
    </div>
  )
}

function ParticipantCard({ data, pi, ci, onItem }: { data: Dataset; pi: number; ci: number; onItem: (chartId: string) => void }) {
  const p = data.participants[pi]
  const mine = useMemo(() => {
    const byChart = new Map<number, Trial>()
    for (const t of data.trials) if (t.p === pi) byChart.set(t.c, t)
    return byChart
  }, [data, pi])
  const ts = [...mine.values()]
  const nOk = ts.filter((t) => t.ok).length
  const clicks = ts.reduce((s, t) => s + nClicks(t), 0)
  const time = ts.reduce((s, t) => s + (t.dur ?? 0), 0)
  const d = p.demo
  const demo: [string, string | undefined][] = [
    ['Gender', d?.gender],
    ['Age', d?.age],
    ['Education', d?.education],
    ['Vis experience', d?.experience],
  ]
  return (
    <div className="rounded-lg bg-white p-3 text-sm ring-1 ring-zinc-200">
      <div className="flex items-baseline justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Participant</span>
        <span className="font-mono text-[11px] text-zinc-400" title={p.id}>{p.id.slice(0, 12)}…</span>
      </div>

      <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-center">
        {([['mini-VLAT', p.vlat], ['CALVI', p.calvi], ['SGL', p.sgl]] as const).map(([label, v]) => (
          <div key={label} className="rounded bg-zinc-50 px-1 py-1">
            <div className="font-mono text-base tabular-nums">{pct(v)}</div>
            <div className="text-[10.5px] text-zinc-500">{label}</div>
          </div>
        ))}
      </div>

      <div className="mt-2 text-[11px] text-zinc-500">
        All items: <b className="font-medium text-zinc-700">{nOk}/{ts.length} correct</b> · {clicks} clicks · {(time / 60000).toFixed(1)} min
      </div>
      <div className="mt-1 flex flex-wrap gap-0.5">
        {data.charts.map((c, i) => {
          const t = mine.get(i)
          const cls = !t ? 'bg-zinc-100 text-zinc-300' : t.ok ? 'bg-emerald-500 text-white' : t.status === 'answered' ? 'bg-red-500 text-white' : 'bg-zinc-300 text-zinc-600'
          return (
            <button
              key={c.id}
              disabled={!t}
              onClick={() => onItem(c.id)}
              title={`${c.id}: ${!t ? 'not shown' : t.ok ? 'correct' : t.status === 'answered' ? `wrong (${t.answer})` : t.status} · ${t ? nClicks(t) : 0} clicks`}
              className={`h-4 w-4 rounded-sm text-[8px] leading-4 ${cls} ${i === ci ? 'ring-2 ring-sky-500 ring-offset-1' : ''} ${c.test === 'CALVI' && data.charts[i - 1]?.test === 'VLAT' ? 'ml-1.5' : ''}`}
            >
              {t && !t.ok && t.status !== 'answered' ? '–' : ''}
            </button>
          )
        })}
      </div>

      <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        {demo.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-zinc-400">{k}</dt>
            <dd className={v ? 'text-zinc-700' : 'text-zinc-300'}>{v ?? 'not answered'}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-2.5 text-[11px] font-medium text-zinc-500">SGL self-ratings (1–6)</div>
      {p.sglItems ? (
        <div className="mt-1 space-y-0.5">
          {p.sglItems.map((v, i) => (
            <div key={i} className="flex items-center gap-2 text-[11px]" title={data.sglPrompts[i]}>
              <span className="w-4 shrink-0 text-right font-mono text-zinc-400">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-zinc-600">{data.sglPrompts[i]}</span>
              <span className="flex shrink-0 gap-px">
                {[1, 2, 3, 4, 5, 6].map((s) => (
                  <span key={s} className={`h-2.5 w-2 rounded-[1px] ${v != null && s <= v ? 'bg-sky-600' : 'bg-zinc-100'}`} />
                ))}
              </span>
              <span className="w-3 shrink-0 font-mono tabular-nums text-zinc-500">{v ?? '—'}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-1 text-xs text-zinc-300">not answered</div>
      )}
    </div>
  )
}

function Chip({ info }: { info: ClickInfo }) {
  const g = GROUP_OF[info.group]
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 ring-inset ring-zinc-200" style={{ background: `${g.color}${info.near ? '14' : '26'}` }}>
      <span className="h-2 w-2 rounded-sm" style={{ background: g.color, opacity: info.near ? 0.5 : 1 }} />
      {g.label}
    </span>
  )
}

function CurrentClick({ info, n }: { info: ClickInfo | null; n: number }) {
  return (
    <div className="rounded-lg bg-white p-3 ring-1 ring-zinc-200">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Current click</div>
      {info ? (
        <div className="mt-1 space-y-1 text-sm">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-zinc-500">#{info.i + 1}/{n}</span>
            <Chip info={info} />
          </div>
          <div className="font-medium">
            {info.near && <span className="font-normal text-zinc-500">near </span>}
            {info.el?.label ?? info.where}
          </div>
          <div className="text-xs text-zinc-500">
            at ({Math.round(info.x)}, {Math.round(info.y)}) px{info.near ? ` · click itself on ${info.where}` : ''}
            {info.reading ? ` · ${info.reading}` : ''}
          </div>
        </div>
      ) : (
        <div className="mt-1 text-sm text-zinc-400">Before the first click: the whole chart is blurred.</div>
      )}
    </div>
  )
}

function Program({ infos, k, onSeek }: { infos: ClickInfo[]; k: number; onSeek: (k: number) => void }) {
  const rs = useMemo(() => runs(infos), [infos])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('[data-cur="1"]')?.scrollIntoView({ block: 'nearest' })
  }, [k])
  return (
    <div className="rounded-lg bg-white ring-1 ring-zinc-200">
      <div className="flex items-baseline justify-between px-3 pt-2.5 pb-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Click trace</span>
        <span className="text-[11px] text-zinc-400">{infos.length} clicks · {rs.length} steps (repeats merged)</span>
      </div>
      <div ref={ref} className="max-h-[38vh] overflow-y-auto px-1.5 pb-1.5">
        {rs.length === 0 && <div className="px-2 py-2 text-sm text-zinc-400">No clicks: answered without revealing anything.</div>}
        {rs.map((r) => {
          const isCur = k - 1 >= r.from && k - 1 <= r.to
          const done = k - 1 >= r.from
          return (
            <button
              key={r.from}
              data-cur={isCur ? '1' : '0'}
              onClick={() => onSeek(r.to + 1)}
              className={`flex w-full items-start gap-2 rounded px-1.5 py-1 text-left text-[12.5px] ${isCur ? 'bg-sky-50 ring-1 ring-sky-200' : 'hover:bg-zinc-50'} ${done ? '' : 'opacity-45'}`}
            >
              <span className="w-12 shrink-0 pt-0.5 text-right font-mono text-[10.5px] text-zinc-400">
                {r.from === r.to ? r.from + 1 : `${r.from + 1}–${r.to + 1}`}
              </span>
              <Chip info={r.info} />
              <span className="min-w-0 flex-1">
                {r.info.near && <span className="text-zinc-400">near </span>}
                {r.info.el?.label ?? r.info.where}
                {r.to > r.from && <span className="text-zinc-400"> ×{r.to - r.from + 1}</span>}
                {r.info.reading && r.info.group !== 'tick-x' && r.info.group !== 'tick-y' && <span className="ml-1 font-mono text-[10.5px] text-zinc-400">{r.info.reading}</span>}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function Tally({ infos }: { infos: ClickInfo[] }) {
  const counts = GROUPS.map((g) => ({ g, n: infos.filter((c) => c.group === g.key).length })).filter((x) => x.n > 0)
  const max = Math.max(1, ...counts.map((c) => c.n))
  if (!infos.length) return null
  return (
    <div className="rounded-lg bg-white p-3 ring-1 ring-zinc-200">
      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Clicks by element type</div>
      {counts.map(({ g, n }) => (
        <div key={g.key} className="flex items-center gap-2 py-0.5 text-xs">
          <span className="w-28 shrink-0 text-zinc-600">{g.label}</span>
          <span className="h-2.5 rounded-sm" style={{ width: `${(n / max) * 100}%`, maxWidth: '10rem', background: g.color }} />
          <span className="font-mono tabular-nums text-zinc-500">{n}</span>
        </div>
      ))}
    </div>
  )
}
