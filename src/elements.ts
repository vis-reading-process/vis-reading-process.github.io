import { useEffect, useState } from 'react'
import type { Trial } from './data'

/** Built by scripts/build_elements.py. */
export type ElKind = 'title' | 'axis-title' | 'tick-x' | 'tick-y' | 'legend' | 'legend-item' | 'mark' | 'mark-edge' | 'label' | 'axis' | 'plot'

export interface El {
  id: number
  kind: ElKind
  type: string
  label: string
  bbox: [number, number, number, number]
  parent?: number
  color?: string
  value?: number
  series?: string | null
  category?: string | null
  text?: string
}

export interface Cal {
  a: number
  b: number
}

export interface ChartEls {
  w: number
  h: number
  scale: number
  kind: string
  plot: [number, number, number, number] | null
  ycal: Cal | null
  xcal: Cal | null
  elements: El[]
}

export type ElementsFile = Record<string, ChartEls>
export type HitsFile = [number[], number[]][]

export async function loadElements(): Promise<{ els: ElementsFile; hits: HitsFile }> {
  const [a, b] = await Promise.all([fetch('/data/elements.json'), fetch('/data/hits.json')])
  if (!a.ok || !b.ok) throw new Error('public/data/elements.json or hits.json missing. Run `npm run build-elements`.')
  return { els: await a.json(), hits: await b.json() }
}

// ---- what each click was on -------------------------------------------------

/** Lanes / chips. 'empty' = background, axis line or the bare legend box. */
export type Group = 'title' | 'axis-title' | 'tick-x' | 'tick-y' | 'legend' | 'mark' | 'mark-edge' | 'label' | 'empty'

export const GROUPS: { key: Group; label: string; color: string }[] = [
  { key: 'title', label: 'title', color: '#f2a600' },
  { key: 'axis-title', label: 'axis title', color: '#6a4ce2' },
  { key: 'tick-y', label: 'y ticks', color: '#008a17' },
  { key: 'tick-x', label: 'x ticks', color: '#00b894' },
  { key: 'legend', label: 'legend', color: '#ee7fac' },
  { key: 'mark', label: 'marks', color: '#257de0' },
  { key: 'mark-edge', label: 'mark top / edge', color: '#f47230' },
  { key: 'label', label: 'data labels', color: '#ec4647' },
  { key: 'empty', label: 'empty space', color: '#a1a1aa' },
]
export const GROUP_OF: Record<Group, (typeof GROUPS)[number]> = Object.fromEntries(GROUPS.map((g) => [g.key, g])) as never

export function groupOf(k: ElKind | undefined): Group {
  switch (k) {
    case 'legend-item':
      return 'legend'
    case 'legend':
    case 'plot':
    case 'axis':
    case undefined:
      return 'empty'
    default:
      return k
  }
}

export interface ClickInfo {
  i: number
  x: number
  y: number
  el: El | null // what the click is attributed to
  near: boolean // the click itself was on empty space; el is the closest element within half a bubble
  group: Group
  where: string // e.g. 'plot area (empty)'
  reading: string | null // axis reading at the click, e.g. 'y≈16,000'
}

function fmt(v: number) {
  const a = Math.abs(v)
  return a >= 100 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : a >= 10 ? v.toFixed(1) : v.toFixed(2)
}

export function clickInfos(t: Trial, ce: ChartEls | undefined, hit: [number[], number[]] | undefined): ClickInfo[] {
  const out: ClickInfo[] = []
  for (let i = 0; i < t.xy.length / 2; i++) {
    const x = t.xy[2 * i]
    const y = t.xy[2 * i + 1]
    const e = hit?.[0][i] ?? -1
    const n = hit?.[1][i] ?? -1
    const at = ce && e >= 0 ? ce.elements[e] : null
    const weak = !at || at.kind === 'plot' || at.kind === 'axis' || at.kind === 'legend'
    const el = weak && ce && n >= 0 ? ce.elements[n] : at
    const near = weak && n >= 0
    let reading: string | null = null
    if (ce?.plot) {
      const [x0, y0, x1, y1] = ce.plot
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) {
        const parts = []
        if (ce.xcal) parts.push(`x≈${fmt(ce.xcal.a * x + ce.xcal.b)}`)
        if (ce.ycal) parts.push(`y≈${fmt(ce.ycal.a * y + ce.ycal.b)}`)
        reading = parts.join(' ') || null
      }
    }
    out.push({ i, x, y, el, near, group: near || !weak ? groupOf(el?.kind) : 'empty', where: at ? at.label : 'outside the chart', reading })
  }
  return out
}

/** An element's label without its value estimate, e.g. "top of bar · Japan (≈52.1)" -> "top of bar · Japan". Elements with the same normalized label are one state. */
export const normLabel = (s: string) => s.replace(/\s*\(≈[^)]*\)/, '').trim()

/** Consecutive clicks on the same element collapse into one step of the "program". */
export interface Run {
  from: number
  to: number
  info: ClickInfo
}
export function runs(infos: ClickInfo[]): Run[] {
  const out: Run[] = []
  for (const c of infos) {
    const last = out[out.length - 1]
    const key = c.el ? `${c.el.id}:${c.near}` : `none:${c.where}`
    const lastKey = last ? (last.info.el ? `${last.info.el.id}:${last.info.near}` : `none:${last.info.where}`) : null
    if (last && key === lastKey) last.to = c.i
    else out.push({ from: c.i, to: c.i, info: c })
  }
  return out
}

// ---- element raster ----------------------------------------------------------

export interface Raster {
  w: number
  h: number
  scale: number
  ids: Int32Array // element id per pixel, -1 = none
}

const rasterCache = new Map<string, Promise<Raster>>()

export function loadRaster(chartId: string, scale: number): Promise<Raster> {
  let p = rasterCache.get(chartId)
  if (!p) {
    p = (async () => {
      const blob = await (await fetch(`/elements/${chartId}.png`)).blob()
      const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
      const c = document.createElement('canvas')
      c.width = bmp.width
      c.height = bmp.height
      const ctx = c.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(bmp, 0, 0)
      const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data
      const ids = new Int32Array(bmp.width * bmp.height)
      for (let j = 0; j < ids.length; j++) ids[j] = d[4 * j + 2] === 255 ? d[4 * j] + 256 * d[4 * j + 1] - 1 : -1
      return { w: bmp.width, h: bmp.height, scale, ids }
    })()
    rasterCache.set(chartId, p)
  }
  return p
}

export function useRaster(chartId: string, scale: number | undefined) {
  const [r, setR] = useState<{ id: string; raster: Raster } | null>(null)
  useEffect(() => {
    if (scale == null) return
    let live = true
    loadRaster(chartId, scale).then((raster) => live && setR({ id: chartId, raster }))
    return () => {
      live = false
    }
  }, [chartId, scale])
  return r?.id === chartId ? r.raster : null
}

export function idAt(r: Raster, x: number, y: number) {
  const X = Math.floor(x * r.scale)
  const Y = Math.floor(y * r.scale)
  if (X < 0 || Y < 0 || X >= r.w || Y >= r.h) return -1
  return r.ids[Y * r.w + X]
}

/** A tinted PNG (data URL) of the given elements, or of every element colored by group. */
export function maskURL(r: Raster, color: (id: number) => [number, number, number, number] | null): string {
  const c = document.createElement('canvas')
  c.width = r.w
  c.height = r.h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(r.w, r.h)
  const cache = new Map<number, [number, number, number, number] | null>()
  for (let j = 0; j < r.ids.length; j++) {
    const id = r.ids[j]
    if (id < 0) continue
    let col = cache.get(id)
    if (col === undefined) {
      col = color(id)
      cache.set(id, col)
    }
    if (col) img.data.set(col, 4 * j)
  }
  ctx.putImageData(img, 0, 0)
  return c.toDataURL()
}

export function hexRGB(h: string): [number, number, number] {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
}
