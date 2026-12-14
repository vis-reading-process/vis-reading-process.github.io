import type { Chart, Trial } from './data'

/**
 * Attention maps, following the authors' create_mask(): each click stamps a filled disc of
 * radius h/28 (image px), lightly blurred; each trial's map is normalized to max 1; a group
 * map is the mean over trials. So a value of 0.3 ≈ "30% of trials put attention here".
 * Trials with no clicks count as all-zero maps.
 */
export interface Grid {
  w: number
  h: number
  scale: number // grid px per image px
  v: Float32Array
}

export function gridFor(chart: Chart, maxDim = 360): Grid {
  const scale = maxDim / Math.max(chart.w, chart.h)
  const w = Math.round(chart.w * scale)
  const h = Math.round(chart.h * scale)
  return { w, h, scale, v: new Float32Array(w * h) }
}

export function attentionMap(chart: Chart, trials: Trial[], maxDim = 360): Grid {
  const g = gridFor(chart, maxDim)
  if (!trials.length) return g
  const r = (chart.h / 28) * g.scale
  const soft = Math.max(1, r * 0.35)
  const R = Math.ceil(r + soft)
  const kSize = 2 * R + 1
  const kernel = new Float32Array(kSize * kSize)
  for (let dy = -R; dy <= R; dy++)
    for (let dx = -R; dx <= R; dx++) {
      const d = Math.hypot(dx, dy)
      kernel[(dy + R) * kSize + dx + R] = d <= r - soft ? 1 : d >= r + soft ? 0 : 0.5 - 0.5 * Math.sin(((d - r) / soft) * (Math.PI / 2))
    }
  const tmp = new Float32Array(g.w * g.h)
  for (const t of trials) {
    if (!t.xy.length) continue
    tmp.fill(0)
    let mx = 0
    for (let i = 0; i < t.xy.length; i += 2) {
      const cx = Math.round(t.xy[i] * g.scale)
      const cy = Math.round(t.xy[i + 1] * g.scale)
      for (let dy = -R; dy <= R; dy++) {
        const y = cy + dy
        if (y < 0 || y >= g.h) continue
        for (let dx = -R; dx <= R; dx++) {
          const x = cx + dx
          if (x < 0 || x >= g.w) continue
          const k = kernel[(dy + R) * kSize + dx + R]
          if (!k) continue
          const j = y * g.w + x
          const nv = tmp[j] + k
          tmp[j] = nv
          if (nv > mx) mx = nv
        }
      }
    }
    if (mx > 0) for (let j = 0; j < tmp.length; j++) g.v[j] += tmp[j] / mx
  }
  for (let j = 0; j < g.v.length; j++) g.v[j] /= trials.length
  return g
}

export const gridMax = (g: Grid) => g.v.reduce((m, x) => (x > m ? x : m), 0)

export function sampleAt(g: Grid, ix: number, iy: number) {
  const x = Math.floor(ix * g.scale)
  const y = Math.floor(iy * g.scale)
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return null
  return g.v[y * g.w + x]
}

// ---- color ----------------------------------------------------------------
// Sequential: one hue (blue), light -> dark. Diverging: blue <-> red with a neutral gray middle.

type RGB = [number, number, number]
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB
const BLUE = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'].map(hex)
const RED = ['#fde0dd', '#f9b4ae', '#f38680', '#ec4647', '#c92f30', '#a01f20', '#741516'].map(hex)

function ramp(stops: RGB[], t: number): RGB {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  const f = x - i
  return [0, 1, 2].map((k) => stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f) as RGB
}

export const BLUE_CSS = 'linear-gradient(to right, #cce3fd, #6aabf1, #2370cd, #0e3d7e)'
export const DIVERGING_CSS = 'linear-gradient(to right, #741516, #ec4647, #efefef, #338ced, #0e3d7e)'

/** Paint a sequential map; alpha rises with value so the chart stays readable underneath. */
export function paintSequential(ctx: CanvasRenderingContext2D, g: Grid, vmax: number) {
  const img = ctx.createImageData(g.w, g.h)
  for (let j = 0; j < g.v.length; j++) {
    const t = vmax > 0 ? g.v[j] / vmax : 0
    if (t <= 0.01) continue
    const [r, gg, b] = ramp(BLUE, t)
    img.data.set([r, gg, b, Math.round(255 * Math.min(0.85, 0.15 + 0.75 * t))], j * 4)
  }
  ctx.putImageData(img, 0, 0)
}

/** Paint a − b: blue where group A attends more, red where group B does. */
export function paintDiverging(ctx: CanvasRenderingContext2D, a: Grid, b: Grid, dmax: number) {
  const img = ctx.createImageData(a.w, a.h)
  for (let j = 0; j < a.v.length; j++) {
    const d = dmax > 0 ? (a.v[j] - b.v[j]) / dmax : 0
    const m = Math.abs(d)
    if (m <= 0.04) continue
    const [r, gg, bl] = ramp(d > 0 ? BLUE : RED, m)
    img.data.set([r, gg, bl, Math.round(255 * Math.min(0.85, 0.1 + 0.8 * m))], j * 4)
  }
  ctx.putImageData(img, 0, 0)
}

export function diffMax(a: Grid, b: Grid) {
  let m = 0
  for (let j = 0; j < a.v.length; j++) m = Math.max(m, Math.abs(a.v[j] - b.v[j]))
  return m
}
