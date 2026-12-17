import { useMemo, useState } from 'react'
import { pct } from './data'
import { GROUP_OF, type Group } from './elements'

/**
 * Path tree colored by error rate.
 *
 * Every answered trial is a sequence of specific elements (repeats merged). The tree branches on the 1st, 2nd, 3rd... element,
 * so each node is a path prefix. Band height = number of trials that took that prefix; color = share of them that answered wrong,
 * relative to the item's overall error rate (gray = average, red = more wrong, green = fewer wrong).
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
const GRAY: [number, number, number] = [228, 228, 231]
const GREENC: [number, number, number] = [26, 152, 80]
const REDC: [number, number, number] = [215, 48, 39]
function colorOf(p: number, base: number) {
  if (p >= base) return mix(GRAY, REDC, Math.min(1, (p - base) / Math.max(0.05, 1 - base)))
  return mix(GRAY, GREENC, Math.min(1, (base - p) / Math.max(0.05, base)))
}

const W = 1200
const H = 620
const GAP = 26

export function PathTree({ items, groupOf, prefix: urlPrefix, onPrefix: setPrefix }: {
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

  const base = items.length ? items.filter((i) => i.wrong).length / items.length : 0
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
          <span>fewer wrong</span>
          <span className="h-2.5 w-40 rounded-full" style={{ background: `linear-gradient(90deg, ${colorOf(0, base)}, ${colorOf(base, base)}, ${colorOf(1, base)})` }} />
          <span>more wrong</span>
          <span className="ml-1">· gray = item average ({pct(base)} wrong)</span>
          <span className="ml-1 inline-block h-3 w-4 rounded-sm border-2 border-zinc-900" /> 95% CI excludes average
        </div>
      </div>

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
            {tree.n} trials · {pct(tree.n ? tree.w / tree.n : 0)} wrong{prefix.length ? ' on this branch' : ''}
          </span>
        </figcaption>
        <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" onMouseLeave={() => setHover(null)}>
          {rects.out.map(({ node, d, y, h, parent }, i) => {
            if (!parent || h < 0.5) return null
            const x0 = (d - 1) * rects.colW + rects.colW - GAP
            const x1 = d * rects.colW
            return <rect key={`l${i}`} x={x0} y={y + 0.5} width={x1 - x0} height={Math.max(0, h - 1)} fill={colorOf(node.w / node.n, base)} opacity={hover && !hl.has(node) ? 0.15 : 0.45} />
          })}
          {rects.out.map(({ node, d, y, h }, i) => {
            if (h < 0.5) return null
            const x = d * rects.colW
            const rw = rects.colW - GAP
            const p = node.n ? node.w / node.n : 0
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
                <rect x={x} y={y + 0.5} width={rw} height={Math.max(0.5, h - 1)} rx={2} fill={colorOf(p, base)} stroke={sig ? '#18181b' : 'white'} strokeWidth={sig ? 2 : 1} />
                {g && <rect x={x} y={y + 0.5} width={4} height={Math.max(0.5, h - 1)} fill={GROUP_OF[g].color} />}
                {h >= 15 && (
                  <text x={x + 8} y={y + (h >= 30 ? 14 : h / 2 + 4)} fontSize={11} fontWeight={600} fill="#18181b" pointerEvents="none">
                    {label}
                  </text>
                )}
                {h >= 30 && (
                  <text x={x + 8} y={y + 27} fontSize={10} fill="#3f3f46" pointerEvents="none">
                    {node.n} trials · {pct(p)} wrong
                  </text>
                )}
                <title>{`${pathText(node)}\n${node.n} trials · ${node.w} wrong (${pct(p)}, 95% CI ${pct(lo)}–${pct(hi)})\nitem average ${pct(base)} wrong${canZoom(node) ? '\nclick to re-root the tree here' : ''}`}</title>
              </g>
            )
          })}
        </svg>
        <div className="mt-1 px-1 text-[11px] text-zinc-500">
          {hover ? (
            <span>
              <span className="font-medium text-zinc-700">{pathText(hover)}</span> · {hover.n} trials · {pct(hover.n ? hover.w / hover.n : 0)} wrong
            </span>
          ) : (
            'Hover a band to see its full path. Click one to re-root the tree on it.'
          )}
        </div>
      </figure>

      <div className="grid gap-4 md:grid-cols-2">
        {([['Paths with more wrong answers than average', standouts.worse], ['Paths with fewer wrong answers than average', standouts.better]] as const).map(([title, list]) => (
          <div key={title} className="rounded-lg bg-white p-3 ring-1 ring-zinc-200">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">{title}</div>
            {list.length === 0 && <div className="text-xs text-zinc-400">None with at least {minN} trials.</div>}
            {list.map(({ node, p, z }) => (
              <button key={pathText(node)} onClick={() => setPrefix(node.path.slice(0, -1))}
                className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-zinc-50" title="show this branch in context">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colorOf(p, base) }} />
                <span className="min-w-0 flex-1">{pathText(node).replace(/^start → /, '')}</span>
                <span className="shrink-0 font-mono tabular-nums text-zinc-600">{pct(p)} of {node.n}</span>
                <span className="w-12 shrink-0 text-right font-mono tabular-nums text-zinc-400">z {z.toFixed(1)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>

      <p className="max-w-4xl text-xs leading-relaxed text-zinc-500">
        Each answered trial is the sequence of specific elements clicked (empty space dropped, repeats merged). The tree branches on the 1st, 2nd, 3rd… element, so every band is a path
        prefix that a group of trials shared. Band height is the number of those trials; color is the share that answered wrong, against this item's average. "answer" bands are
        trials that answered after that many steps; "other" pools branches with fewer than {minN} trials. A black outline means the 95% Wilson interval excludes the average, and z is
        (rate − average) / binomial SE. Neither is corrected for the many paths compared, so treat outlines as pointers, not findings. Skipped and timed-out trials are left out.
      </p>
    </div>
  )
}
