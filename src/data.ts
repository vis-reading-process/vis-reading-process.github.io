/**
 * Chang et al. 2025, "Tell Me Without Telling Me" (arXiv:2508.03713), OSF 2crb9.
 * Built by scripts/fetch_osf.py into public/data/chang2025.json.
 *
 * BubbleView: participants saw a blurred chart and clicked to reveal a sharp bubble.
 * Only clicks were logged (no hover / mousemove), in order, without per-click timestamps.
 * xy are in the chart PNG's natural pixel space.
 */

export interface Chart {
  id: string
  test: 'VLAT' | 'CALVI'
  question: string
  options: string[]
  correct: string
  w: number
  h: number
}

export interface Participant {
  id: string
  vlat: number | null
  calvi: number | null
  sgl: number | null
  /** Demographics questionnaire (null if not answered): gender, age, education, experience. */
  demo: { gender?: string; age?: string; education?: string; experience?: string } | null
  /** Subjective Graph Literacy self-ratings, 10 items on a 1–6 scale (prompts in Dataset.sglPrompts). */
  sglItems: (number | null)[] | null
}

export interface Trial {
  c: number
  p: number
  order: number
  answer: string
  ok: boolean
  status: 'answered' | 'skip' | 'timeout'
  dur: number | null // ms
  start: string | null
  mult: number | null // screen px / image px
  xy: number[] // flat [x0, y0, x1, y1, ...] in image px
}

export interface Dataset {
  source: { paper: string; arxiv: string; osf: string; notes: string }
  charts: Chart[]
  sglPrompts: string[]
  participants: Participant[]
  trials: Trial[]
}

export async function loadDataset(): Promise<Dataset> {
  const r = await fetch('/data/chang2025.json')
  if (!r.ok) throw new Error(`public/data/chang2025.json: HTTP ${r.status}. Run \`npm run fetch-data\` first.`)
  return r.json()
}

export const nClicks = (t: Trial) => t.xy.length / 2

/** BubbleView bubble radius: 32 screen px, so 32 / multiplier in image px. */
export const bubbleR = (t: Trial) => 32 / (t.mult ?? 1)

// ---- group splits ----------------------------------------------------------

export type SplitKey = 'none' | 'correct' | 'vlat' | 'calvi' | 'sgl'

export const SPLITS: { key: SplitKey; label: string; a: string; b: string }[] = [
  { key: 'none', label: 'Everyone', a: 'All', b: '' },
  { key: 'correct', label: 'Correct vs wrong', a: 'Correct', b: 'Wrong / skip / timeout' },
  { key: 'vlat', label: 'mini-VLAT score', a: 'High VLAT', b: 'Low VLAT' },
  { key: 'calvi', label: 'CALVI score', a: 'High CALVI', b: 'Low CALVI' },
  { key: 'sgl', label: 'SGL self-rating', a: 'High SGL', b: 'Low SGL' },
]

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export function medians(ps: Participant[]) {
  const of = (k: 'vlat' | 'calvi' | 'sgl') => median(ps.map((p) => p[k]).filter((v): v is number => v != null))
  return { vlat: of('vlat'), calvi: of('calvi'), sgl: of('sgl') }
}

/** Which side of a split a trial falls on: 'a', 'b', or null (excluded). High = strictly above the median. */
export function sideOf(t: Trial, key: SplitKey, ps: Participant[], med: ReturnType<typeof medians>): 'a' | 'b' | null {
  if (key === 'none') return 'a'
  if (key === 'correct') return t.ok ? 'a' : 'b'
  const v = ps[t.p][key]
  if (v == null) return null
  return v > med[key] ? 'a' : 'b'
}

export const pct = (v: number | null | undefined, d = 0) => (v == null ? '—' : `${(v * 100).toFixed(d)}%`)
export const secs = (ms: number | null) => (ms == null ? '—' : `${(ms / 1000).toFixed(1)} s`)
