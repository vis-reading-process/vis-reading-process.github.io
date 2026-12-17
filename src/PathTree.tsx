import { useMemo, useState } from 'react'
import { pct, type Chart } from './data'
import { GROUP_OF, hexRGB, maskURL, normLabel, useRaster, type ChartEls, type Group } from './elements'

/**
 * Path tree colored by accuracy.
 *
 * Every answered trial is a sequence of specific elements (repeats merged). The tree branches on the 1st, 2nd, 3rd... element,
 * so each node is a path prefix. Band height = number of trials that took that prefix; color = their accuracy (share answered
 * correctly), on one green scale from near-white (0%) to dark green (100%).
 * Branches with fewer than `minN` trials are pooled into "other". Click a node to re-root the tree on it.
 */

export interface PathSeq {
  seq: string[]
  wrong: boolean
}

const END = 'answer'
const OTHER = 'other'

interface TNode {
  key: string // element label, or END / OTHER
  path: string[] // full prefix from start, including this node (not for END / OTHER)
  n: number
  w: number
  pooled?: number // OTHER: how many distinct branches were pooled
  children: TNode[]
}

function build(items: PathSeq[], prefix: string[], depth: number, minN: number): TNode {
  const root: TNode = { key: prefix[prefix.length - 1] ?? 'start', path: prefix, n: items.length, w: items.filter((i) => i.wrong).length, children: [] }
  const rec = (node: TNode, its: PathSeq[], d: number, left: number) => {
    if (left === 0) return
    const by = new Map<string, PathSeq[]>()
    for (const it of its) {
      const k = d < it.seq.length ? it.seq[d] : END
      by.set(k, [...(by.get(k) ?? []), it])
    }
    const kids: TNode[] = []
    const rest: PathSeq[] = []
    let pooled = 0
    for (const [k, g] of by) {
      if (g.length < minN && k !== END) {
        rest.push(...g)
        pooled++
        continue
      }
      const c: TNode = { key: k, path: k === END ? node.path : [...node.path, k], n: g.length, w: g.filter((i) => i.wrong).length, children: [] }
      if (k !== END) rec(c, g, d + 1, left - 1)
      kids.push(c)
    }
    kids.sort((a, b) => (a.key === END ? 1 : 0) - (b.key === END ? 1 : 0) || b.n - a.n)
    if (rest.length) kids.push({ key: OTHER, path: node.path, n: rest.length, w: rest.filter((i) => i.wrong).length, pooled, children: [] })
    node.children = kids
  }
  rec(root, items, prefix.length, depth)
  return root
}

/** Wilson 95% interval for a proportion. */
function wilson(w: number, n: number): [number, number] {
  if (!n) return [0, 1]
  const z = 1.96
  const p = w / n
  const den = 1 + (z * z) / n
  const c = (p + (z * z) / (2 * n)) / den
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den
  return [c - h, c + h]
}

const mix = (a: [number, number, number], b: [number, number, number], t: number) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`
// single-hue green (ColorBrewer Greens): 0% accurate = near-white, 100% = dark green
const G0: [number, number, number] = [247, 252, 245]
const G1: [number, number, number] = [116, 196, 118]
const G2: [number, number, number] = [0, 68, 27]
function colorOf(acc: number) {
  const t = Math.max(0, Math.min(1, acc))
  return t < 0.5 ? mix(G0, G1, t / 0.5) : mix(G1, G2, (t - 0.5) / 0.5)
}
const inkOn = (acc: number) => (acc > 0.62 ? ['#ffffff', '#ecfdf5'] : ['#18181b', '#3f3f46'])
const OUTLINE = '#f59e0b'

const W = 1200
const H = 620
const GAP = 26

export function PathTree({ chart, ce, items, groupOf, prefix: urlPrefix, onPrefix: setPrefix }: {
  chart: Chart
  ce: ChartEls | undefined
  items: PathSeq[]
  groupOf: (key: string) => Group | null
  prefix: string[] // the element path the tree is re-rooted on (kept in the URL)
  onPrefix: (p: string[]) => void
}) {
  const [depth, setDepth] = useState(5)
  const [minN, setMinN] = useState(5)
  // a prefix from the URL that no trial took (e.g. edited by hand) falls back to its longest existing part
  const prefix = useMemo(() => {
    let k = urlPrefix.length
    while (k > 0 && !items.some((i) => urlPrefix.slice(0, k).every((e, j) => i.seq[j] === e))) k--
    return urlPrefix.slice(0, k)
  }, [items, urlPrefix])
  const [hover, setHover] = useState<TNode | null>(null)

  const base = items.length ? items.filter((i) => i.wrong).length / items.length : 0 // error rate; accuracy = 1 - base
  const sub = useMemo(() => items.filter((i) => prefix.every((k, j) => i.seq[j] === k)), [items, prefix])
  const tree = useMemo(() => build(sub, prefix, depth, minN), [sub, prefix, depth, minN])

  // icicle layout: children split their parent's vertical span by trial count
  const rects = useMemo(() => {
    const out: { node: TNode; d: number; y: number; h: number; parent: TNode | null }[] = []
    const colW = W / (depth + 1)
    const walk = (node: TNode, d: number, y: number, h: number, parent: TNode | null) => {
      out.push({ node, d, y, h, parent })
      let yy = y
      for (const c of node.children) {
        const ch = node.n ? (c.n / node.n) * h : 0
        walk(c, d + 1, yy, ch, node)
        yy += ch
      }
    }
    walk(tree, 0, 0, H, null)
    return { out, colW }
  }, [tree, depth])

  // prefixes whose error rate differs most from the item's, by z-score (no multiple-comparison correction)
  const standouts = useMemo(() => {
    const all: { node: TNode; z: number; p: number }[] = []
    const walk = (n: TNode) => {
      for (const c of n.children) {
        if (c.key !== END && c.key !== OTHER && c.n >= minN) {
          const p = c.w / c.n
          all.push({ node: c, p, z: (p - base) / Math.sqrt(Math.max(1e-9, (base * (1 - base)) / c.n)) })
        }
        walk(c)
      }
    }
    walk(tree)
    return {
      worse: all.filter((a) => a.z > 0).sort((a, b) => b.z - a.z).slice(0, 6),
      better: all.filter((a) => a.z < 0).sort((a, b) => a.z - b.z).slice(0, 4),
    }
  }, [tree, base, minN])

  const pathText = (n: TNode) => {
    const steps = n.key === END ? [...n.path, 'answer'] : n.key === OTHER ? [...n.path, `other (${n.pooled} rarer branches)`] : n.path
    return ['start', ...steps].join(' → ')
  }
  const canZoom = (n: TNode) => n.key !== END && n.key !== OTHER && n.children.length > 0 && n !== tree
  const hl = new Set<TNode>()
  if (hover) {
    // highlight the hovered node's ancestors
    let cur: TNode | null = hover
    while (cur) {
      hl.add(cur)
      cur = rects.out.find((r) => r.node === cur)?.parent ?? null
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex items-center gap-1.5 text-zinc-600">
          steps
          <input type="range" min={2} max={8} value={depth} onChange={(e) => setDepth(+e.target.value)} className="w-24" />
          <span className="w-4 font-mono text-xs tabular-nums">{depth}</span>
        </label>
        <label className="flex items-center gap-1.5 text-zinc-600">
          min trials per branch
          <input type="range" min={1} max={20} value={minN} onChange={(e) => setMinN(+e.target.value)} className="w-24" />
          <span className="w-5 font-mono text-xs tabular-nums">{minN}</span>
        </label>
        <div className="ml-auto flex items-center gap-2 text-[11px] text-zinc-500">
          <span>0% accurate</span>
          <span className="relative h-2.5 w-44 rounded-full ring-1 ring-zinc-200" style={{ background: `linear-gradient(90deg, ${colorOf(0)}, ${colorOf(0.5)}, ${colorOf(1)})` }}>
            <span className="absolute -top-1 h-4.5 w-0.5 bg-zinc-900" style={{ left: `${(1 - base) * 100}%` }} title="item average" />
          </span>
          <span>100%</span>
          <span className="ml-1">· tick = item average ({pct(1 - base)} accurate)</span>
          <span className="ml-1 inline-block h-3 w-4 rounded-sm border-2" style={{ borderColor: OUTLINE }} /> 95% CI excludes average
        </div>
      </div>

      <ChartPeek chart={chart} ce={ce}
        path={hover ? hover.path : prefix}
        hot={hover && hover.key !== END && hover.key !== OTHER ? hover.path[hover.path.length - 1] ?? null : !hover ? prefix[prefix.length - 1] ?? null : null}
        caption={hover ? pathText(hover) : prefix.length ? pathText(tree) : null} />

      <figure className="rounded-lg bg-white p-2 ring-1 ring-zinc-200">
        <figcaption className="mb-1.5 flex flex-wrap items-baseline gap-1 px-1 text-sm">
          <button onClick={() => setPrefix([])} className={prefix.length ? 'text-sky-700 hover:underline' : 'font-medium'}>start</button>
          {prefix.map((k, i) => (
            <span key={i} className="flex items-baseline gap-1">
              <span className="text-zinc-300">→</span>
              <button onClick={() => setPrefix(prefix.slice(0, i + 1))} className={i === prefix.length - 1 ? 'font-medium' : 'text-sky-700 hover:underline'}>{k}</button>
            </span>
          ))}
          <span className="ml-auto text-xs text-zinc-500">
            {tree.n} trials · {pct(tree.n ? 1 - tree.w / tree.n : 0)} accurate{prefix.length ? ' on this branch' : ''}
          </span>
        </figcaption>
        <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" onMouseLeave={() => setHover(null)}>
          {rects.out.map(({ node, d, y, h, parent }, i) => {
            if (!parent || h < 0.5) return null
            const x0 = (d - 1) * rects.colW + rects.colW - GAP
            const x1 = d * rects.colW
            return <rect key={`l${i}`} x={x0} y={y + 0.5} width={x1 - x0} height={Math.max(0, h - 1)} fill={colorOf(1 - node.w / node.n)} opacity={hover && !hl.has(node) ? 0.15 : 0.45} />
          })}
          {rects.out.map(({ node, d, y, h }, i) => {
            if (h < 0.5) return null
            const x = d * rects.colW
            const rw = rects.colW - GAP
            const p = node.n ? node.w / node.n : 0
            const acc = 1 - p
            const [ink, ink2] = inkOn(acc)
            const [lo, hi] = wilson(node.w, node.n)
            const sig = node !== tree && (lo > base || hi < base)
            const g = node.key !== END && node.key !== OTHER && node !== tree ? groupOf(node.key) : null
            const dim = hover && !hl.has(node)
            const maxChars = Math.floor((rw - 12) / 6.2)
            const name = node === tree ? (prefix.length ? node.key : 'start') : node.key === OTHER ? `other (${node.pooled} branches)` : node.key
            const label = name.length > maxChars ? `${name.slice(0, maxChars - 1)}…` : name
            return (
              <g key={i} opacity={dim ? 0.3 : 1} className={canZoom(node) ? 'cursor-pointer' : ''}
                onMouseEnter={() => setHover(node)} onClick={() => canZoom(node) && setPrefix(node.path)}>
                <rect x={x} y={y + 0.5} width={rw} height={Math.max(0.5, h - 1)} rx={2} fill={colorOf(acc)} stroke={sig ? OUTLINE : '#e4e4e7'} strokeWidth={sig ? 2.5 : 1} />
                {g && <rect x={x} y={y + 0.5} width={4} height={Math.max(0.5, h - 1)} fill={GROUP_OF[g].color} />}
                {h >= 15 && (
                  <text x={x + 8} y={y + (h >= 30 ? 14 : h / 2 + 4)} fontSize={11} fontWeight={600} fill={ink} pointerEvents="none">
                    {label}
                  </text>
                )}
                {h >= 30 && (
                  <text x={x + 8} y={y + 27} fontSize={10} fill={ink2} pointerEvents="none">
                    {node.n} trials · {pct(acc)} accurate
                  </text>
                )}
                <title>{`${pathText(node)}\n${node.n} trials · ${node.n - node.w} correct (${pct(acc)} accurate, 95% CI ${pct(1 - hi)}–${pct(1 - lo)})\nitem average ${pct(1 - base)} accurate${canZoom(node) ? '\nclick to re-root the tree here' : ''}`}</title>
              </g>
            )
          })}
        </svg>
        <div className="mt-1 px-1 text-[11px] text-zinc-500">
          {hover ? (
            <span>
              <span className="font-medium text-zinc-700">{pathText(hover)}</span> · {hover.n} trials · {pct(hover.n ? 1 - hover.w / hover.n : 0)} accurate
            </span>
          ) : (
            'Hover a band to see its full path. Click one to re-root the tree on it.'
          )}
        </div>
      </figure>

      <div className="grid gap-4 md:grid-cols-2">
        {([['Paths with lower accuracy than average', standouts.worse], ['Paths with higher accuracy than average', standouts.better]] as const).map(([title, list]) => (
          <div key={title} className="rounded-lg bg-white p-3 ring-1 ring-zinc-200">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">{title}</div>
            {list.length === 0 && <div className="text-xs text-zinc-400">None with at least {minN} trials.</div>}
            {list.map(({ node, p, z }) => (
              <button key={pathText(node)} onClick={() => setPrefix(node.path.slice(0, -1))}
                className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-zinc-50" title="show this branch in context">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colorOf(1 - p) }} />
                <span className="min-w-0 flex-1">{pathText(node).replace(/^start → /, '')}</span>
                <span className="shrink-0 font-mono tabular-nums text-zinc-600">{pct(1 - p)} of {node.n}</span>
                <span className="w-12 shrink-0 text-right font-mono tabular-nums text-zinc-400">z {(-z).toFixed(1)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>

      <p className="max-w-4xl text-xs leading-relaxed text-zinc-500">
        Each answered trial is the sequence of specific elements clicked (empty space dropped, repeats merged). The tree branches on the 1st, 2nd, 3rd… element, so every band is a path
        prefix that a group of trials shared. Band height is the number of those trials; color is their accuracy, from near-white (0% correct) to dark green (100%). "answer" bands
        are trials that answered after that many steps; "other" pools branches with fewer than {minN} trials. An amber outline means the 95% Wilson interval of the band's accuracy
        excludes the item average, and z is (accuracy − average) / binomial SE. Neither is corrected for the many paths compared, so treat outlines as pointers, not findings. Skipped and timed-out trials are left out.
      </p>
    </div>
  )
}

// ---- the chart, with the hovered band's element highlighted -------------------

const HOT = '#0284c7'

/** Elements per normalized label: their ids and the union of their boxes. */
function useLabelIndex(ce: ChartEls | undefined) {
  return useMemo(() => {
    const m = new Map<string, { ids: Set<number>; box: [number, number, number, number] }>()
    for (const e of ce?.elements ?? []) {
      if (e.kind === 'plot' || e.kind === 'axis' || e.kind === 'legend') continue
      const k = normLabel(e.label)
      const cur = m.get(k)
      if (!cur) m.set(k, { ids: new Set([e.id]), box: [...e.bbox] as [number, number, number, number] })
      else {
        cur.ids.add(e.id)
        cur.box = [Math.min(cur.box[0], e.bbox[0]), Math.min(cur.box[1], e.bbox[1]), Math.max(cur.box[2], e.bbox[2]), Math.max(cur.box[3], e.bbox[3])]
      }
    }
    return m
  }, [ce])
}

/** Step badges sit just outside an element's top-left corner, so they don't cover its label. */
const badgeAt = (b: [number, number, number, number], s: number): [number, number] => [b[0] - 6 * s, b[1] - 6 * s]

/**
 * The item's chart. `hot` (the hovered band's element) is tinted and boxed; the earlier steps of `path` get numbered badges,
 * so the path reads 1 → 2 → 3 on the chart.
 */
function ChartPeek({ chart, ce, path, hot, caption }: { chart: Chart; ce: ChartEls | undefined; path: string[]; hot: string | null; caption: string | null }) {
  const raster = useRaster(chart.id, ce?.scale)
  const index = useLabelIndex(ce)
  const hotEl = hot ? index.get(hot) : undefined
  const tint = useMemo(() => {
    if (!raster || !hotEl) return null
    const col = hexRGB(HOT)
    return maskURL(raster, (id) => (hotEl.ids.has(id) ? [...col, 150] : null) as never)
  }, [raster, hotEl])
  const s = chart.w / 850
  const steps = path.map((k, i) => ({ k, i, el: index.get(k) })).filter((x) => x.el)

  return (
    <figure className="sticky -top-4 z-10 rounded-lg bg-white p-2 shadow-sm ring-1 ring-zinc-200">
      <div className="mb-1 min-h-4 px-1 text-[11px] text-zinc-500">
        {caption ? <span className="font-medium text-zinc-700">{caption}</span> : 'Hover a band below to highlight its element here. Numbers mark the earlier steps of its path.'}
      </div>
      <svg viewBox={`0 0 ${chart.w} ${chart.h}`} className="mx-auto block max-h-[32vh] w-full">
        <image href={`/charts/${chart.id}.png`} width={chart.w} height={chart.h} opacity={hot || steps.length ? 0.55 : 1} />
        {tint && <image href={tint} width={chart.w} height={chart.h} style={{ imageRendering: 'pixelated' }} />}
        {hotEl && (
          <rect x={hotEl.box[0] - 4 * s} y={hotEl.box[1] - 4 * s} width={hotEl.box[2] - hotEl.box[0] + 8 * s} height={hotEl.box[3] - hotEl.box[1] + 8 * s}
            rx={3 * s} fill="none" stroke={HOT} strokeWidth={2.5 * s} />
        )}
        {steps.length > 1 && (
          <polyline points={steps.map(({ el }) => { const [x, y] = badgeAt(el!.box, s); return `${x},${y}` }).join(' ')}
            fill="none" stroke="#18181b" strokeOpacity={0.45} strokeWidth={1.6 * s} strokeDasharray={`${5 * s} ${4 * s}`} />
        )}
        {steps.map(({ k, i, el }) => {
          const [cx, cy] = badgeAt(el!.box, s)
          const isHot = k === hot && i === path.length - 1
          return (
            <g key={i}>
              <circle cx={cx} cy={cy} r={13 * s} fill={isHot ? HOT : '#18181b'} stroke="white" strokeWidth={1.5 * s} />
              <text x={cx} y={cy + 5 * s} textAnchor="middle" fontSize={14 * s} fontWeight={700} fill="white">{i + 1}</text>
            </g>
          )
        })}
      </svg>
    </figure>
  )
}
