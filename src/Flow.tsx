import { useMemo, useState } from 'react'
import { pct, type Dataset, type Trial } from './data'
import { clickInfos, GROUP_OF, GROUPS, type ChartEls, type Group, type HitsFile } from './elements'
import type { FlowLayout, NavPatch } from './App'
import { PathTree, type PathSeq } from './PathTree'

/**
 * Element-to-element transitions on one item.
 *
 * 1. Each trial becomes a sequence of specific elements ("x tick · Taiwan", "top of bar · Taiwan", "legend · Vodka").
 *    Elements with the same label are one node. Clicks on empty space are dropped, and repeats are merged.
 * 2. A node sits at the mean position of every click on it, over all trials of the item, so both graphs share one layout.
 * 3. An edge a → b carries P(next = b | at a): the share of a's outgoing moves that went to b, counted separately
 *    for trials answered correctly and trials answered wrongly. "start" and "answer" bracket each sequence.
 */

const START = '⟨start⟩'
const END = '⟨answer⟩'

interface NodeInfo {
  key: string
  short: string
  group: Group
  x: number
  y: number
}
interface Side {
  n: number // trials
  visits: Map<string, number> // trials that visited the node at least once
  out: Map<string, Map<string, number>> // a -> b -> count
  outN: Map<string, number>
}
interface FlowModel {
  nodes: Map<string, NodeInfo>
  ok: Side
  bad: Side
  seqOf: Map<number, string[]> // trial index -> its element sequence
  excluded: number // skipped / timed-out trials
}

const normLabel = (s: string) => s.replace(/\s*\(≈[^)]*\)/, '').trim()
const shortOf = (label: string) => label.split(' · ').slice(1).join(' · ') || label

function emptySide(): Side {
  return { n: 0, visits: new Map(), out: new Map(), outN: new Map() }
}

function buildFlow(data: Dataset, ce: ChartEls | undefined, hits: HitsFile, ci: number): FlowModel {
  const pos = new Map<string, { sx: number; sy: number; n: number; group: Group }>()
  const seqOf = new Map<number, string[]>()
  const ok = emptySide()
  const bad = emptySide()
  let excluded = 0
  data.trials.forEach((t: Trial, i) => {
    if (t.c !== ci) return
    const seq: string[] = []
    for (const c of clickInfos(t, ce, hits[i])) {
      if (!c.el || c.group === 'empty') continue
      const key = normLabel(c.el.label)
      const p = pos.get(key) ?? { sx: 0, sy: 0, n: 0, group: c.group }
      p.sx += c.x
      p.sy += c.y
      p.n++
      pos.set(key, p)
      if (seq[seq.length - 1] !== key) seq.push(key)
    }
    seqOf.set(i, seq)
    if (t.status !== 'answered') {
      excluded++
      return
    }
    const side = t.ok ? ok : bad
    side.n++
    for (const k of new Set(seq)) side.visits.set(k, (side.visits.get(k) ?? 0) + 1)
    const path = [START, ...seq, END]
    for (let j = 0; j + 1 < path.length; j++) {
      const [a, b] = [path[j], path[j + 1]]
      let m = side.out.get(a)
      if (!m) side.out.set(a, (m = new Map()))
      m.set(b, (m.get(b) ?? 0) + 1)
      side.outN.set(a, (side.outN.get(a) ?? 0) + 1)
    }
  })
  const nodes = new Map<string, NodeInfo>()
  for (const [key, p] of pos) nodes.set(key, { key, short: shortOf(key), group: p.group, x: p.sx / p.n, y: p.sy / p.n })
  return { nodes, ok, bad, seqOf, excluded }
}

const prob = (s: Side, a: string, b: string) => {
  const n = s.out.get(a)?.get(b) ?? 0
  const tot = s.outN.get(a) ?? 0
  return { n, p: tot ? n / tot : 0, tot }
}

type Edge = { a: string; b: string; p: number; n: number }
const GREEN = '#0a8f2a'
const RED = '#d0353a'

/** Edges that pass the probability / count thresholds, weakest first so strong ones draw on top. */
function filterEdges(side: Side, minP: number, minN: number, ends: boolean): Edge[] {
  const out: Edge[] = []
  for (const [a, m] of side.out)
    for (const [b, n] of m) {
      const p = n / (side.outN.get(a) ?? 1)
      if (!ends && (a === START || b === END)) continue
      if (p < minP || n < minN) continue
      out.push({ a, b, p, n })
    }
  return out.sort((x, y) => x.p - y.p)
}

/** How many times the element occurs in the group's (repeat-merged) sequences. Every occurrence has one outgoing move. */
const occ = (side: Side, k: string) => (k === END ? side.n : side.outN.get(k) ?? 0)
const p0 = (v: number) => `${Math.round(v * 100)}%`

export function FlowView({ data, ce, hits, ci, layout, path, node, onNav }: {
  data: Dataset; ce: ChartEls | undefined; hits: HitsFile; ci: number
  layout: FlowLayout; path: string[]; node: string | null; onNav: (n: NavPatch) => void
}) {
  const chart = data.charts[ci]
  const model = useMemo(() => buildFlow(data, ce, hits, ci), [data, ce, hits, ci])
  const setLayout = (v: FlowLayout) => onNav({ layout: v })
  const [minP, setMinP] = useState(0.15)
  const [minN, setMinN] = useState(3)
  const [ends, setEnds] = useState(true)
  // ignore a node from the URL that this item doesn't have
  const focus = node && (model.nodes.has(node) || node === START || node === END) ? node : null
  const setFocus = (k: string | null) => onNav({ node: k })
  const [hover, setHover] = useState<string | null>(null)
  const f = hover ?? focus
  const sides = [
    ['Correct', model.ok, GREEN],
    ['Wrong', model.bad, RED],
  ] as const
  const pathItems = useMemo<PathSeq[]>(() => {
    const out: PathSeq[] = []
    for (const [i, seq] of model.seqOf) {
      const t = data.trials[i]
      if (t.status === 'answered') out.push({ seq, wrong: !t.ok })
    }
    return out
  }, [model, data])
  const layoutToggle = (
    <div className="flex rounded-md bg-zinc-100 p-0.5 text-xs">
      {([['chart', 'Over the chart'], ['tree', 'Node-link tree'], ['paths', 'Path tree · error rate']] as const).map(([v, label]) => (
        <button key={v} onClick={() => setLayout(v)} className={`rounded px-2 py-0.5 ${layout === v ? 'bg-white font-medium shadow-sm' : 'text-zinc-500'}`}>
          {label}
        </button>
      ))}
    </div>
  )

  if (layout === 'paths')
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center">{layoutToggle}</div>
        <PathTree key={chart.id} items={pathItems} groupOf={(k) => model.nodes.get(k)?.group ?? null} prefix={path} onPrefix={(v) => onNav({ path: v })} />
      </div>
    )

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {layoutToggle}
        <label className="flex items-center gap-1.5 text-zinc-600">
          min P
          <input type="range" min={0} max={0.6} step={0.01} value={minP} onChange={(e) => setMinP(+e.target.value)} className="w-28" />
          <span className="w-9 font-mono text-xs tabular-nums">{pct(minP)}</span>
        </label>
        <label className="flex items-center gap-1.5 text-zinc-600">
          min moves
          <input type="range" min={1} max={20} step={1} value={minN} onChange={(e) => setMinN(+e.target.value)} className="w-24" />
          <span className="w-5 font-mono text-xs tabular-nums">{minN}</span>
        </label>
        <label className="flex items-center gap-1 text-xs text-zinc-600">
          <input type="checkbox" checked={ends} onChange={(e) => setEnds(e.target.checked)} /> start / answer
        </label>
        <div className="ml-auto flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] text-zinc-500">
          {GROUPS.filter((g) => g.key !== 'empty').map((g) => (
            <span key={g.key} className="flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />
              {g.label}
            </span>
          ))}
        </div>
      </div>

      <div className={`grid gap-4 ${layout === 'chart' ? 'lg:grid-cols-2' : ''}`}>
        {sides.map(([title, side, color]) => {
          const edges = filterEdges(side, minP, minN, ends)
          const common = {
            title, side, color, model, edges, focus: f,
            onHover: setHover,
            onFocus: (k: string) => setFocus(focus === k ? null : k),
            onClear: () => setFocus(null),
          }
          return (
            <figure key={title} className="rounded-lg bg-white p-2 ring-1 ring-zinc-200">
              <figcaption className="mb-1.5 flex items-baseline justify-between px-1 text-sm">
                <span className="font-medium" style={{ color }}>{title}</span>
                <span className="text-xs text-zinc-500">
                  {side.n} trials · {edges.length} moves shown
                </span>
              </figcaption>
              {layout === 'chart' ? <ChartGraph {...common} chart={chart} ends={ends} /> : <TreeGraph {...common} />}
            </figure>
          )
        })}
      </div>

      {f && <FocusTable model={model} k={f} />}

      <p className="max-w-4xl text-xs leading-relaxed text-zinc-500">
        Aggregated over all participants on this item. Each trial is turned into a sequence of the specific elements clicked (clicks on empty space dropped, repeats on the same
        element merged); elements with the same label are one node. The number in a node is how many times the element occurs in the group's sequences, and node size follows it.
        The number on an arrow a → b is the probability that the next element after a was b, out of all moves leaving a (including to "answer").
        Over the chart, a node sits at the mean position of all clicks on it, over every trial of this item. In the tree, columns are the fewest steps from "start" along the
        arrows shown; arrows that go back to an earlier column are revisits, so this is a transition graph rather than a strict DAG.
        "Wrong" is answered-but-incorrect; {model.excluded} skipped or timed-out trials are left out. Hover or click a node to see only its moves.
      </p>
    </div>
  )
}

interface GraphProps {
  title: string
  side: Side
  color: string
  model: FlowModel
  edges: Edge[]
  focus: string | null
  onHover: (k: string | null) => void
  onFocus: (k: string) => void
  onClear: () => void
}

/** Shared drawing of a node: colored disc with its occurrence count inside, label outside. */
function NodeMark({ k, x, y, r, s, label, labelBelow, props, linked }: {
  k: string; x: number; y: number; r: number; s: number; label: string | null; labelBelow?: boolean
  props: GraphProps; linked: Set<string>
}) {
  const { model, side, focus } = props
  const isEnd = k === START || k === END
  const g = isEnd ? null : GROUP_OF[model.nodes.get(k)!.group]
  const dim = focus && focus !== k && !linked.has(k)
  const n = occ(side, k)
  const visits = side.visits.get(k) ?? 0
  return (
    <g opacity={dim ? 0.18 : 1} className="cursor-pointer"
      onMouseEnter={() => props.onHover(k)} onMouseLeave={() => props.onHover(null)} onClick={() => props.onFocus(k)}>
      <circle cx={x} cy={y} r={r} fill={g?.color ?? '#3f3f46'} fillOpacity={isEnd ? 1 : 0.9} stroke={focus === k ? '#18181b' : 'white'} strokeWidth={(focus === k ? 2.5 : 1.2) * s} />
      <text x={x} y={y + 3.4 * s} textAnchor="middle" fontSize={9.5 * s} fontWeight={700} fill="white" pointerEvents="none">
        {n}
      </text>
      {label && (
        <text x={x} y={labelBelow ? y + r + 11 * s : y - r - 3.5 * s} textAnchor="middle" fontSize={10.5 * s} fontWeight={600}
          fill="#18181b" stroke="white" strokeWidth={3 * s} paintOrder="stroke" pointerEvents="none">
          {label}
        </text>
      )}
      <title>
        {isEnd ? `${k}: ${n}` : `${k}\noccurs ${n}× in ${props.title.toLowerCase()} sequences · visited in ${visits} of ${side.n} trials (${pct(visits / Math.max(1, side.n))})`}
      </title>
    </g>
  )
}

/** Probability label on an edge, at the curve's midpoint. */
function EdgeLabel({ x, y, e, color, s }: { x: number; y: number; e: Edge; color: string; s: number }) {
  return (
    <text x={x} y={y + 3.5 * s} textAnchor="middle" fontSize={10 * s} fontWeight={700} fill={color} stroke="white" strokeWidth={3.2 * s} paintOrder="stroke" pointerEvents="none">
      {p0(e.p)}
    </text>
  )
}

function useFocusSets(edges: Edge[], focus: string | null) {
  const shown = focus ? edges.filter((e) => e.a === focus || e.b === focus) : edges
  return { shown, linked: new Set(shown.flatMap((e) => [e.a, e.b])) }
}

function EdgePath({ d, e, color, w, mid, side }: { d: string; e: Edge; color: string; w: number; mid: string; side: Side }) {
  return (
    <path d={d} fill="none" stroke={color} strokeOpacity={0.25 + 0.65 * e.p} strokeWidth={w} markerEnd={`url(#${mid})`}>
      <title>{`${e.a} → ${e.b}\nP = ${pct(e.p)} (${e.n} of ${side.outN.get(e.a)} moves)`}</title>
    </path>
  )
}

function Arrow({ id, color }: { id: string; color: string }) {
  return (
    <defs>
      <marker id={id} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" fill={color} />
      </marker>
    </defs>
  )
}

// ---- (1) over the chart --------------------------------------------------------

function ChartGraph(props: GraphProps & { chart: Dataset['charts'][number]; ends: boolean }) {
  const { side, model, chart, edges, focus, color, ends } = props
  const s = chart.w / 850
  const M = chart.w * 0.1
  const visited = [...side.visits.keys()]
  const maxOcc = Math.max(1, ...visited.map((k) => occ(side, k)))
  const at = (k: string) =>
    k === START ? { x: -M / 2, y: chart.h / 2 } : k === END ? { x: chart.w + M / 2, y: chart.h / 2 } : model.nodes.get(k)!
  const rOf = (k: string) => (k === START || k === END ? 15 * s : (8 + 12 * Math.sqrt(occ(side, k) / maxOcc)) * s)
  const { shown, linked } = useFocusSets(edges, focus)
  const mid = `arrow-chart-${props.title}`

  const curve = (a: string, b: string) => {
    const A = at(a)
    const B = at(b)
    const dx = B.x - A.x
    const dy = B.y - A.y
    const L = Math.hypot(dx, dy) || 1
    const [ux, uy] = [dx / L, dy / L]
    const x1 = A.x + ux * rOf(a)
    const y1 = A.y + uy * rOf(a)
    const x2 = B.x - ux * (rOf(b) + 3 * s)
    const y2 = B.y - uy * (rOf(b) + 3 * s)
    const bend = Math.min(0.25 * L, 60 * s)
    const cx = (x1 + x2) / 2 - uy * bend
    const cy = (y1 + y2) / 2 + ux * bend
    return { d: `M${x1},${y1} Q${cx},${cy} ${x2},${y2}`, mx: 0.25 * x1 + 0.5 * cx + 0.25 * x2, my: 0.25 * y1 + 0.5 * cy + 0.25 * y2 }
  }
  const paths = shown.map((e) => ({ e, ...curve(e.a, e.b) }))

  return (
    <svg viewBox={`${-M} 0 ${chart.w + 2 * M} ${chart.h}`} className="block w-full" onClick={(e) => (e.target as Element).closest('g') == null && props.onClear()}>
      <Arrow id={mid} color={color} />
      <image href={`/charts/${chart.id}.png`} width={chart.w} height={chart.h} opacity={0.35} style={{ filter: 'grayscale(1)' }} />
      {paths.map(({ e, d }) => <EdgePath key={`${e.a}>${e.b}`} d={d} e={e} color={color} w={(0.8 + 7 * e.p) * s} mid={mid} side={side} />)}
      {[...(ends ? [START, END] : []), ...visited].map((k) => {
        const p = at(k)
        const isEnd = k === START || k === END
        const rate = (side.visits.get(k) ?? 0) / Math.max(1, side.n)
        const show = isEnd || focus === k || linked.has(k) || rate >= 0.12
        return (
          <NodeMark key={k} k={k} x={p.x} y={p.y} r={rOf(k)} s={s} props={props} linked={linked}
            label={show ? (isEnd ? (k === START ? 'start' : 'answer') : model.nodes.get(k)!.short) : null} />
        )
      })}
      {paths.map(({ e, mx, my }) => <EdgeLabel key={`${e.a}>${e.b}`} x={mx} y={my} e={e} color={color} s={s} />)}
    </svg>
  )
}

// ---- (2) node-link tree on white -------------------------------------------------

const COL_W = 190
const ROW_H = 62

/** Columns = fewest steps from start along the shown edges; rows ordered by the barycenter of predecessors. */
function treeLayout(edges: Edge[], side: Side) {
  const keys = new Set<string>([START, END])
  for (const e of edges) keys.add(e.a).add(e.b)
  const succ = new Map<string, string[]>()
  for (const e of edges) if (e.b !== END) succ.set(e.a, [...(succ.get(e.a) ?? []), e.b])
  const depth = new Map<string, number>([[START, 0]])
  const bfs = (queue: string[]) => {
    while (queue.length) {
      const a = queue.shift()!
      for (const b of succ.get(a) ?? []) if (!depth.has(b)) { depth.set(b, depth.get(a)! + 1); queue.push(b) }
    }
  }
  bfs([START])
  // nodes "start" can't reach along the shown edges: root a new BFS at the most frequent one, until all are placed
  for (;;) {
    const rest = [...keys].filter((k) => k !== END && !depth.has(k))
    if (!rest.length) break
    const root = rest.sort((a, b) => occ(side, b) - occ(side, a))[0]
    depth.set(root, 1)
    bfs([root])
  }
  const maxD = Math.max(0, ...[...depth.values()])
  depth.set(END, maxD + 1)
  const layers: string[][] = Array.from({ length: maxD + 2 }, () => [])
  for (const k of keys) layers[depth.get(k)!].push(k)
  for (const L of layers) L.sort((a, b) => occ(side, b) - occ(side, a))
  const nRows = Math.max(...layers.map((L) => L.length))
  const H = nRows * ROW_H + 40
  const y = new Map<string, number>()
  const place = () => layers.forEach((L) => L.forEach((k, i) => y.set(k, H / 2 + (i - (L.length - 1) / 2) * ROW_H)))
  place()
  for (let sweep = 0; sweep < 6; sweep++) {
    for (const L of layers.slice(1)) {
      const bary = new Map<string, number>()
      for (const k of L) {
        let sw = 0
        let sy = 0
        for (const e of edges) if (e.b === k && depth.get(e.a)! < depth.get(k)!) { sw += e.n; sy += e.n * y.get(e.a)! }
        bary.set(k, sw ? sy / sw : y.get(k)!)
      }
      L.sort((a, b) => bary.get(a)! - bary.get(b)!)
    }
    place()
  }
  const pos = new Map<string, { x: number; y: number; d: number }>()
  for (const k of keys) pos.set(k, { x: 70 + depth.get(k)! * COL_W, y: y.get(k)!, d: depth.get(k)! })
  return { pos, W: 140 + (maxD + 1) * COL_W, H }
}

function TreeGraph(props: GraphProps) {
  const { side, model, edges, focus, color } = props
  const { pos, W, H } = useMemo(() => treeLayout(edges, side), [edges, side])
  const keys = [...pos.keys()]
  const maxOcc = Math.max(1, ...keys.filter((k) => k !== START && k !== END).map((k) => occ(side, k)))
  const rOf = (k: string) => (k === START || k === END ? 16 : 9 + 10 * Math.sqrt(occ(side, k) / maxOcc))
  const { shown, linked } = useFocusSets(edges, focus)
  const mid = `arrow-tree-${props.title}`
  const trunc = (t: string) => (t.length > 28 ? `${t.slice(0, 27)}…` : t)

  const paths = shown.map((e) => {
    const A = pos.get(e.a)!
    const B = pos.get(e.b)!
    const ra = rOf(e.a)
    const rb = rOf(e.b) + 3
    if (B.d > A.d) {
      // forward: horizontal S-curve
      const [x1, y1, x2, y2] = [A.x + ra, A.y, B.x - rb, B.y]
      const c = (x2 - x1) / 2
      return { e, d: `M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 }
    }
    // back or same column: arc that bulges upward
    const dx = B.x - A.x
    const dy = B.y - A.y
    const L = Math.hypot(dx, dy) || 1
    const [ux, uy] = [dx / L, dy / L]
    const [x1, y1, x2, y2] = [A.x + ux * ra, A.y + uy * ra, B.x - ux * rb, B.y - uy * rb]
    const bend = 30 + 0.3 * L
    const cx = (x1 + x2) / 2 + uy * bend * (dx <= 0 ? 1 : -1)
    const cy = (y1 + y2) / 2 - Math.abs(ux) * bend
    return { e, d: `M${x1},${y1} Q${cx},${cy} ${x2},${y2}`, mx: 0.25 * x1 + 0.5 * cx + 0.25 * x2, my: 0.25 * y1 + 0.5 * cy + 0.25 * y2 }
  })

  return (
    <div className="overflow-x-auto bg-white">
      <svg viewBox={`0 -20 ${W} ${H + 20}`} className="mx-auto block" style={{ width: '100%', minWidth: Math.min(W, 900), maxWidth: W * 1.15 }}
        onClick={(e) => (e.target as Element).closest('g') == null && props.onClear()}>
        <Arrow id={mid} color={color} />
        <rect x={0} y={-20} width={W} height={H + 20} fill="white" />
        {paths.map(({ e, d }) => <EdgePath key={`${e.a}>${e.b}`} d={d} e={e} color={color} w={0.8 + 6 * e.p} mid={mid} side={side} />)}
        {keys.map((k) => {
          const p = pos.get(k)!
          const isEnd = k === START || k === END
          return (
            <NodeMark key={k} k={k} x={p.x} y={p.y} r={rOf(k)} s={1} props={props} linked={linked} labelBelow
              label={isEnd ? (k === START ? 'start' : 'answer') : trunc(model.nodes.get(k)!.key)} />
          )
        })}
        {paths.map(({ e, mx, my }) => <EdgeLabel key={`${e.a}>${e.b}`} x={mx} y={my} e={e} color={color} s={1} />)}
      </svg>
    </div>
  )
}

/** Outgoing and incoming moves of one node, correct vs wrong side by side. */
function FocusTable({ model, k }: { model: FlowModel; k: string }) {
  const rows = (dir: 'out' | 'in') => {
    const keys = new Set<string>()
    for (const s of [model.ok, model.bad]) {
      if (dir === 'out') for (const b of s.out.get(k)?.keys() ?? []) keys.add(b)
      else for (const [a, m] of s.out) if (m.has(k)) keys.add(a)
    }
    return [...keys]
      .map((o) => {
        const [a, b] = dir === 'out' ? [k, o] : [o, k]
        return { o, ok: prob(model.ok, a, b), bad: prob(model.bad, a, b) }
      })
      .sort((x, y) => y.ok.n + y.bad.n - (x.ok.n + x.bad.n))
      .slice(0, 12)
  }
  return (
    <div className="rounded-lg bg-white p-3 ring-1 ring-zinc-200">
      <div className="mb-1 text-sm font-medium">{k}</div>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <div className="text-[11px] text-zinc-500">P(next = row | at this element)</div>
          <MoveTable dir="out" rows={rows('out')} />
        </div>
        <div>
          <div className="text-[11px] text-zinc-500">P(next = this element | at row)</div>
          <MoveTable dir="in" rows={rows('in')} />
        </div>
      </div>
    </div>
  )
}

type MoveRow = { o: string; ok: ReturnType<typeof prob>; bad: ReturnType<typeof prob> }

function MoveTable({ dir, rows }: { dir: 'out' | 'in'; rows: MoveRow[] }) {
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-[10.5px] uppercase tracking-wider text-zinc-400">
          <th className="py-1 font-semibold">{dir === 'out' ? 'next element' : 'previous element'}</th>
          <th className="w-24 py-1 text-right font-semibold text-emerald-700">correct</th>
          <th className="w-24 py-1 text-right font-semibold text-red-700">wrong</th>
          <th className="w-16 py-1 text-right font-semibold">Δ pts</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ o, ok, bad }) => {
          const d = (ok.p - bad.p) * 100
          return (
            <tr key={o} className="border-t border-zinc-100">
              <td className="py-0.5 pr-2">{o}</td>
              <td className="py-0.5 text-right font-mono tabular-nums">{pct(ok.p)} <span className="text-zinc-400">({ok.n})</span></td>
              <td className="py-0.5 text-right font-mono tabular-nums">{pct(bad.p)} <span className="text-zinc-400">({bad.n})</span></td>
              <td className={`py-0.5 text-right font-mono tabular-nums ${Math.abs(d) >= 10 ? (d > 0 ? 'text-emerald-700' : 'text-red-700') : 'text-zinc-400'}`}>
                {d > 0 ? '+' : ''}{d.toFixed(0)}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
