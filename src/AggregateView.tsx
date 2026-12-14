import { useEffect, useMemo, useRef, useState } from 'react'
import { medians, pct, sideOf, SPLITS, type Dataset, type SplitKey, type Trial } from './data'
import { attentionMap, BLUE_CSS, diffMax, DIVERGING_CSS, gridMax, paintDiverging, paintSequential, sampleAt, type Grid } from './heat'

type Hover = { x: number; y: number } | null

export function AggregateView({ data, ci }: { data: Dataset; ci: number }) {
  const chart = data.charts[ci]
  const [split, setSplit] = useState<SplitKey>('correct')
  const [showDots, setShowDots] = useState(false)
  const [hover, setHover] = useState<Hover>(null)
  const med = useMemo(() => medians(data.participants), [data])
  const def = SPLITS.find((s) => s.key === split)!

  const groups = useMemo(() => {
    const a: Trial[] = []
    const b: Trial[] = []
    for (const t of data.trials) {
      if (t.c !== ci) continue
      const s = sideOf(t, split, data.participants, med)
      if (s === 'a') a.push(t)
      else if (s === 'b') b.push(t)
    }
    return { a, b }
  }, [data, ci, split, med])

  const maps = useMemo(() => {
    const A = attentionMap(chart, groups.a)
    const B = split === 'none' ? null : attentionMap(chart, groups.b)
    const vmax = Math.max(gridMax(A), B ? gridMax(B) : 0)
    return { A, B, vmax, dmax: B ? diffMax(A, B) : 0 }
  }, [chart, groups, split])

  const at = (g: Grid | null) => (hover && g ? sampleAt(g, hover.x, hover.y) : null)
  const readout = hover ? (
    <span className="font-mono tabular-nums">
      {def.a}: {pct(at(maps.A))}
      {maps.B && (
        <>
          {' '}· {def.b}: {pct(at(maps.B))} · Δ {(((at(maps.A) ?? 0) - (at(maps.B) ?? 0)) * 100).toFixed(0)} pts
        </>
      )}
    </span>
  ) : (
    <span className="text-zinc-400">Hover a map to read values</span>
  )

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-1.5">
          <span className="text-zinc-500">Compare</span>
          <select value={split} onChange={(e) => setSplit(e.target.value as SplitKey)} className="rounded-md border border-zinc-200 bg-white px-2 py-1">
            {SPLITS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-zinc-600">
          <input type="checkbox" checked={showDots} onChange={(e) => setShowDots(e.target.checked)} /> show raw clicks
        </label>
        <div className="ml-auto rounded-md bg-white px-2 py-1 text-xs ring-1 ring-zinc-200">{readout}</div>
      </div>
      {split !== 'none' && split !== 'correct' && (
        <p className="-mt-1 mb-3 text-xs text-zinc-500">
          Median split over all participants: high = score above the median ({split === 'sgl' ? pct(med.sgl) : pct(med[split], 1)}).
        </p>
      )}

      <div className={`grid gap-4 ${maps.B ? 'xl:grid-cols-3 md:grid-cols-2' : 'max-w-3xl'}`}>
        <Panel title={def.a} n={groups.a.length} chart={chart} trials={groups.a} dots={showDots} onHover={setHover} hover={hover}
          paint={(ctx) => paintSequential(ctx, maps.A, maps.vmax)} grid={maps.A} legend={<SeqLegend vmax={maps.vmax} />} />
        {maps.B && (
          <>
            <Panel title={def.b} n={groups.b.length} chart={chart} trials={groups.b} dots={showDots} onHover={setHover} hover={hover}
              paint={(ctx) => paintSequential(ctx, maps.B!, maps.vmax)} grid={maps.B} legend={<SeqLegend vmax={maps.vmax} />} />
            <Panel title={`Difference: ${def.a} − ${def.b}`} chart={chart} trials={[]} dots={false} onHover={setHover} hover={hover}
              paint={(ctx) => paintDiverging(ctx, maps.A, maps.B!, maps.dmax)} grid={maps.A}
              legend={<DivLegend dmax={maps.dmax} a={def.a} b={def.b} />} />
          </>
        )}
      </div>
      <p className="mt-4 max-w-3xl text-xs leading-relaxed text-zinc-500">
        Each click stamps a disc of radius h/28, as in the authors' <code>create_mask()</code>. Each trial's map is scaled to a maximum of 1, and a group's map is the mean over its
        trials, so a value of 30% means roughly 30% of that group's trials put attention there. Trials with no clicks count as empty maps. Both group maps share one color scale.
      </p>
    </div>
  )
}

function Panel(props: {
  title: string
  n?: number
  chart: Dataset['charts'][number]
  trials: Trial[]
  dots: boolean
  grid: Grid
  paint: (ctx: CanvasRenderingContext2D) => void
  legend: React.ReactNode
  hover: Hover
  onHover: (h: Hover) => void
}) {
  const { chart, grid, paint, hover } = props
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, grid.w, grid.h)
    paint(ctx)
  }, [grid, paint])

  const k = chart.w / 850
  const move = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    props.onHover({ x: ((e.clientX - r.left) / r.width) * chart.w, y: ((e.clientY - r.top) / r.height) * chart.h })
  }

  return (
    <figure className="rounded-lg bg-white p-2 ring-1 ring-zinc-200">
      <figcaption className="mb-1.5 flex items-baseline justify-between px-1 text-sm">
        <span className="font-medium">{props.title}</span>
        {props.n != null && <span className="text-xs text-zinc-500">{props.n} trials</span>}
      </figcaption>
      <div className="relative cursor-crosshair" onMouseMove={move} onMouseLeave={() => props.onHover(null)}>
        <img src={`/charts/${chart.id}.png`} alt={chart.id} className="block w-full opacity-60 grayscale" draggable={false} />
        <canvas ref={ref} width={grid.w} height={grid.h} className="absolute inset-0 h-full w-full" />
        <svg viewBox={`0 0 ${chart.w} ${chart.h}`} className="pointer-events-none absolute inset-0 h-full w-full">
          {props.dots &&
            props.trials.flatMap((t, ti) =>
              Array.from({ length: t.xy.length / 2 }, (_, i) => (
                <circle key={`${ti}-${i}`} cx={t.xy[2 * i]} cy={t.xy[2 * i + 1]} r={2.2 * k} fill="#18181b" fillOpacity={0.35} />
              )),
            )}
          {hover && (
            <g stroke="#18181b" strokeWidth={1.2 * k} fill="none">
              <circle cx={hover.x} cy={hover.y} r={chart.h / 28} strokeDasharray={`${4 * k} ${3 * k}`} />
              <circle cx={hover.x} cy={hover.y} r={1.5 * k} fill="#18181b" />
            </g>
          )}
        </svg>
      </div>
      <div className="mt-1.5 px-1">{props.legend}</div>
    </figure>
  )
}

function SeqLegend({ vmax }: { vmax: number }) {
  return (
    <div className="flex items-center gap-2 text-[11px] text-zinc-500">
      <span>0%</span>
      <span className="h-2 flex-1 rounded-full" style={{ background: BLUE_CSS }} />
      <span className="font-mono">{pct(vmax)}</span>
      <span>of trials attending</span>
    </div>
  )
}

function DivLegend({ dmax, a, b }: { dmax: number; a: string; b: string }) {
  return (
    <div className="flex items-center gap-2 text-[11px] text-zinc-500">
      <span className="font-mono">−{(dmax * 100).toFixed(0)}</span>
      <span className="h-2 flex-1 rounded-full" style={{ background: DIVERGING_CSS }} />
      <span className="font-mono">+{(dmax * 100).toFixed(0)} pts</span>
      <span className="whitespace-nowrap">
        <span className="text-red-700">■</span> {b} more · <span className="text-blue-700">■</span> {a} more
      </span>
    </div>
  )
}
