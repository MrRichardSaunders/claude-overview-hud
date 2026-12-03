// Pure logic for the Ember HUD: plan parsing, plain-language "now", ETA maths
// and formatting. No engine calls here, so tests can drive it directly.

export type StepStatus = 'pending' | 'in_progress' | 'completed'
export type Step = { content: string; status: StepStatus }

export type HudMode = 'working' | 'needs-you' | 'done'

/** Default guess for one step before anything has been measured. */
export const DEFAULT_STEP_MS = 90_000

// ---------------------------------------------------------------- plan

const STATUS: Record<string, StepStatus> = {
  pending: 'pending',
  in_progress: 'in_progress',
  inprogress: 'in_progress',
  running: 'in_progress',
  active: 'in_progress',
  completed: 'completed',
  complete: 'completed',
  done: 'completed',
}

function asSteps(raw: unknown): Step[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const steps: Step[] = []
  for (const row of raw) {
    if (typeof row !== 'object' || row === null) return null
    const r = row as Record<string, unknown>
    const content = typeof r.content === 'string' ? r.content : typeof r.text === 'string' ? r.text : null
    if (content === null) return null
    const status = STATUS[String(r.status ?? 'pending').toLowerCase()] ?? 'pending'
    if (status === 'completed' || r.status !== 'deleted') steps.push({ content, status })
  }
  return steps.length > 0 ? steps : null
}

/**
 * The task list as this host writes it: Claude Code's own TodoWrite, the
 * desktop app's plan tool, or anything else shaped like a list of steps.
 */
export function parsePlan(tool: string, input: unknown): Step[] | null {
  if (typeof input !== 'object' || input === null) return null
  const i = input as Record<string, unknown>
  if (tool === 'TodoWrite') return asSteps(i.todos)
  if (tool.endsWith('update_plan') || tool === 'TodoWrite') return asSteps(i.items)
  if ('todos' in i) return asSteps(i.todos)
  if ('items' in i) return asSteps(i.items)
  return null
}

/** True for the plan tools whose call carries only a cursor move, not a new list. */
export function isPlanAdvance(tool: string, input: unknown): boolean {
  if (!tool.endsWith('update_plan') || typeof input !== 'object' || input === null) return false
  const i = input as Record<string, unknown>
  return !('items' in i) && ('advance' in i || 'done' in i || 'start' in i)
}

/** Move the cursor on for a plan tool call that carried no new list. */
export function advancePlan(steps: readonly Step[], input: unknown): Step[] {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const next = steps.map((s) => ({ ...s }))
  const mark = (n: number, status: StepStatus) => {
    const s = next[n - 1]
    if (s) s.status = status
  }
  if (Array.isArray(i.done)) for (const n of i.done) if (typeof n === 'number') mark(n, 'completed')
  if (typeof i.start === 'number') mark(i.start, 'in_progress')
  if (i.advance === true) {
    const cur = next.findIndex((s) => s.status === 'in_progress')
    if (cur >= 0) {
      const s = next[cur]
      if (s) s.status = 'completed'
    }
    const nextPending = next.findIndex((s) => s.status === 'pending')
    if (nextPending >= 0) {
      const s = next[nextPending]
      if (s) s.status = 'in_progress'
    }
  }
  return next
}

export function planCounts(steps: readonly Step[]): { total: number; done: number; current: number } {
  const done = steps.filter((s) => s.status === 'completed').length
  const idx = steps.findIndex((s) => s.status === 'in_progress')
  return { total: steps.length, done, current: idx >= 0 ? idx : done }
}

export function isPlanDone(steps: readonly Step[]): boolean {
  return steps.length > 0 && steps.every((s) => s.status === 'completed')
}

// ------------------------------------------------------- what it's doing

function tail(path: string): string {
  const parts = path.split('/').filter((p) => p.length > 0)
  return parts[parts.length - 1] ?? path
}

function clip(text: string, n: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length <= n ? one : one.slice(0, Math.max(0, n - 1)) + '…'
}

function humanTool(tool: string): string {
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(tool)
  const name = mcp ? mcp[2] ?? tool : tool
  return clip(
    name
      .replace(/[_-]+/g, ' ')
      .replace(/([a-z\d])([A-Z])/g, '$1 $2')
      .toLowerCase(),
    34,
  )
}

/** The running tool, said the way a person would say it. */
export function nowText(tool: string, input: unknown): string {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const str = (k: string): string | null => (typeof i[k] === 'string' ? (i[k] as string) : null)
  const file = str('file_path') ?? str('path') ?? str('notebook_path')

  switch (tool) {
    case 'Bash':
    case 'BashOutput': {
      const d = str('description')
      if (d) return clip(d, 44)
      const cmd = str('command')
      return cmd ? `Running ${clip(cmd, 34)}` : 'Running a command'
    }
    case 'Read':
      return file ? `Reading ${clip(tail(file), 30)}` : 'Reading a file'
    case 'Write':
      return file ? `Writing ${clip(tail(file), 30)}` : 'Writing a file'
    case 'Edit':
    case 'NotebookEdit':
      return file ? `Editing ${clip(tail(file), 30)}` : 'Editing a file'
    case 'Grep': {
      const p = str('pattern')
      return p ? `Searching for ${clip(p, 26)}` : 'Searching the code'
    }
    case 'Glob':
      return 'Looking for files'
    case 'WebFetch': {
      const u = str('url')
      try {
        return u ? `Reading ${new URL(u).host}` : 'Reading a page'
      } catch {
        return 'Reading a page'
      }
    }
    case 'WebSearch':
      return 'Searching the web'
    case 'Agent':
    case 'Task': {
      const d = str('description')
      return d ? `Subagent: ${clip(d, 30)}` : 'Running a subagent'
    }
    case 'Skill': {
      const s = str('skill')
      return s ? `Using the ${clip(s, 26)} skill` : 'Using a skill'
    }
    case 'TodoWrite':
      return 'Updating the plan'
    case 'Artifact':
      return 'Publishing an artifact'
    case 'ToolSearch':
      return 'Loading tools'
    default: {
      if (tool.endsWith('update_plan')) return 'Updating the plan'
      const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(tool)
      if (mcp) return clip(`${humanTool(mcp[2] ?? '')} (${(mcp[1] ?? '').replace(/_/g, ' ')})`, 44)
      return humanTool(tool)
    }
  }
}

// ------------------------------------------------------------- numbers

export function median(ns: readonly number[]): number {
  if (ns.length === 0) return 0
  const s = [...ns].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  if (s.length % 2 === 1) return s[mid] ?? 0
  return ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}

/** Median absolute deviation: spread that one slow step cannot blow up. */
export function spread(ns: readonly number[]): number {
  if (ns.length < 2) return 0
  const m = median(ns)
  return median(ns.map((n) => Math.abs(n - m)))
}

/**
 * A step's estimate: the carried-over baseline blended with this run's own
 * pace, which is given the greater weight once a few steps have landed.
 */
export function blendEstimate(baselineMs: number, durations: readonly number[]): number {
  const base = baselineMs > 0 ? baselineMs : DEFAULT_STEP_MS
  if (durations.length === 0) return base
  const observed = median(durations)
  const w = Math.min(0.75, 0.35 + 0.2 * durations.length)
  return Math.max(1_000, observed * w + base * (1 - w))
}

export type Eta = { leftMs: number; stepEstMs: number; plusMinusMin: number; doneAtMs: number }

export function estimate(args: {
  steps: readonly Step[]
  durations: readonly number[]
  baselineMs: number
  stepElapsedMs: number
  nowMs: number
}): Eta {
  const { steps, durations, baselineMs, stepElapsedMs, nowMs } = args
  const stepEstMs = blendEstimate(baselineMs, durations)
  const { total, done } = planCounts(steps)
  const hasCurrent = steps.some((s) => s.status === 'in_progress')
  const after = Math.max(0, total - done - (hasCurrent ? 1 : 0))
  // A step already past its estimate still has something left: never promise zero.
  const current = hasCurrent ? Math.max(stepEstMs * 0.15, stepEstMs - stepElapsedMs) : 0
  const leftMs = Math.round(current + after * stepEstMs)
  const remaining = after + (hasCurrent ? 1 : 0)
  const sd = Math.max(stepEstMs * 0.25, spread(durations))
  const plusMinusMin = Math.max(1, Math.round((sd * Math.sqrt(Math.max(1, remaining))) / 60_000))
  return { leftMs, stepEstMs, plusMinusMin, doneAtMs: nowMs + leftMs }
}

// ----------------------------------------------------------- formatting

/** "45s", "3 min", "1h 20m": the big number, kept short. */
export function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${Math.max(1, s)}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

/** "38s", "1m 30s", "1h 04m": elapsed and estimates in the sub-line. */
export function fmtSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 === 0 ? `${m}m` : `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  return `${h}h ${String(m % 60).padStart(2, '0')}m`
}

export function fmtTimeOfDay(epochMs: number, tz?: string): string {
  const d = new Date(epochMs)
  const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false }
  if (tz) opts.timeZone = tz
  try {
    return new Intl.DateTimeFormat('en-GB', opts).format(d)
  } catch {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
}

const RING = ['○', '◔', '◑', '◕', '●'] as const

/** The progress ring, drawn in the cells a band has: a fill glyph. */
export function ringGlyph(frac: number): string {
  const f = Math.max(0, Math.min(1, frac))
  if (f >= 1) return '●'
  const i = Math.min(RING.length - 2, Math.floor(f * 4))
  return RING[f === 0 ? 0 : Math.max(1, i)] ?? '○'
}

export function contextLevel(pct: number): 'fine' | 'critical' {
  return pct >= 90 ? 'critical' : 'fine'
}

// ------------------------------------------------------- the paused clock

export type RunLike = { startedAt: number; stepStartedAt: number }
export type PauseLike = { stepMs: number; planMs: number; since: number | null }

/** Pause-free ms spent in the current stage. */
export function stepElapsed(run: RunLike, pause: PauseLike, now: number): number {
  return Math.max(0, now - run.stepStartedAt - pause.stepMs - (pause.since === null ? 0 : now - pause.since))
}

/** Pause-free ms spent on the whole run. */
export function runElapsed(run: RunLike, pause: PauseLike, now: number): number {
  return Math.max(0, now - run.startedAt - pause.planMs - (pause.since === null ? 0 : now - pause.since))
}

/** Where the cursor sits, or -1 when no stage is marked as the current one. */
export function currentOf(steps: readonly Step[]): number {
  return steps.findIndex((s) => s.status === 'in_progress')
}

// ------------------------------------------- the shapes $.state holds
// These mirror types/index.d.ts, which must stay self-contained.

export type Run = {
  steps: Step[]
  title: string | null
  startedAt: number
  stepStartedAt: number
  durations: number[]
  estAtStart: number
}
export type Pause = { stepMs: number; planMs: number; since: number | null }
export type Waiting = { label: string; since: number }
export type Ctx = { tokens?: number; window: number; percent?: number }
export type Finished = {
  at: number
  actualMs: number
  estMs: number
  title: string | null
  stages: number
  /** The step the run ended on. Absent on a reading an earlier version stored. */
  last?: string | null
}

export const NO_PAUSE: Pause = { stepMs: 0, planMs: 0, since: null }

/**
 * How long an unanswered permission ask must stand before it counts as a
 * person waiting: auto mode's classifier settles its own asks far inside this.
 */
export const GRACE_MS = 2_000

/** How long the Done reading stands before the band clears itself. */
export const DONE_SHOWS_FOR_MS = 10 * 60_000

/**
 * A `tool.call` carries the tool's arguments spread beside `tool` (`e.command`
 * for Bash), not under an `input` key as `tool.check` does: this is that call's
 * arguments on their own.
 */
const RESERVED = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta'])

export function callInput(e: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(e)) if (!RESERVED.has(k)) out[k] = e[k]
  return out
}

// ------------------------------------------------- a plan already in flight

/** One transcript row as `$.session.messages()` hands it over. */
export type Row = {
  role: 'user' | 'assistant'
  text: string
  toolUses?: readonly { tool: string; input: Record<string, unknown> }[]
}

/**
 * Replay the session's own rows to find the plan as it stands: the last task
 * list written, with every later cursor move applied on top, and the request
 * that was in force when it started. A mod that loads mid-session has no
 * state of its own, and this is how it catches up.
 *
 * A run that already finished is not recovered: there is nothing left to show.
 */
export function recoverRun(rows: readonly Row[]): { steps: Step[]; title: string | null } | null {
  let steps: Step[] | null = null
  let title: string | null = null
  let titleAtStart: string | null = null

  for (const row of rows) {
    if (row.role === 'user') {
      const first = row.text
        .split('\n')
        .map((l) => l.replace(/^[\s>*\-#]+/, '').trim())
        .find((l) => l.length > 0 && !l.startsWith('<'))
      if (first !== undefined) title = first.length > 76 ? first.slice(0, 75) + '…' : first
    }
    for (const use of row.toolUses ?? []) {
      const written = parsePlan(use.tool, use.input)
      if (written !== null) {
        steps = written
        titleAtStart = title
      } else if (steps !== null && isPlanAdvance(use.tool, use.input)) {
        steps = advancePlan(steps, use.input)
      }
    }
  }

  if (steps === null || isPlanDone(steps)) return null
  return { steps, title: titleAtStart ?? title }
}

// ---------------------------------------------------------------------------
// The task's name. Row 1 carries the goal, not the request: a prompt is long,
// pasted, polite and full of detail, and none of that says what the task is
// for. So the raw text is condensed here at once, and a one-line model call
// (register.tsx) replaces that reading with a real summary a moment later.
// ---------------------------------------------------------------------------

/** Openings that say nothing about the goal, stripped front to back. */
const LEAD_IN =
  /^(?:hi|hey|hello|ok|okay|right|so|now|also|and|then|please|pls|thanks|thank you|can you|could you|would you|will you|i need you to|i want you to|i'd like you to|i would like you to|let us|let's|lets|we need to|we should|you should|you need to|i need|i want|help me|go ahead and|just|quick one|one more thing)\b[\s,:.\-]*/i

/** Sentences that only react, carrying no goal of their own. */
const REACTION = /^(?:i (?:like|love|hate|see|get|understand|agree)|that(?:'s| is)|this (?:is|looks)|nice|great|perfect|cool|thanks|thank you|good|lovely|yes|no|yep|nope|sure)\b/i

/**
 * Drop what a pasted request carries but says nothing with: wrapper tags,
 * fenced code, quoted lines, bare URLs.
 */
export function stripNoise(text: string): string {
  return text
    .replace(/<[^>]*>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s*[>|].*$/gm, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[ \t]+/g, ' ')
}

/** Strip every lead-in stacked at the front of one sentence. */
function unlead(s: string): string {
  let out = s.trim()
  for (let i = 0; i < 4; i++) {
    const cut = out.replace(LEAD_IN, '')
    if (cut === out) break
    out = cut.trim()
  }
  return out
}

/**
 * A first reading of the goal, taken from the request itself: the first
 * sentence that asks for something, shorn of its lead-in and cut to length.
 * Null when nothing in the text asks for anything.
 */
export function goalFromPrompt(text: string, maxWords = 8): string | null {
  const sentences = stripNoise(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  let fallback: string | null = null
  for (const sentence of sentences) {
    const bare = unlead(sentence).split(/;| - | -- /)[0]?.trim() ?? ''
    const words = bare.split(/\s+/).filter((w) => w.length > 0)
    if (words.length < 2) continue
    const cut = words.length > maxWords ? words.slice(0, maxWords).join(' ') + '…' : words.join(' ')
    const trimmed = cut
      .replace(/[.,:;!?]+$/, '')
      .replace(/\s+please$/i, '')
      .replace(/\s+(?:for|to)\s+(?:me|us)$/i, '')
      .replace(/[.,:;!?]+$/, '')
    const title = trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
    if (REACTION.test(bare)) {
      fallback ??= title
      continue // a reaction is not a goal: keep looking for the ask
    }
    return title
  }
  return fallback
}

/** What the summarizer is asked, with the bulk of a long request left off. */
export function titlePrompt(text: string): string {
  const body = stripNoise(text).trim()
  return body.length > 1200 ? body.slice(0, 1200) + '…' : body
}

/**
 * Hold the model's one line to a title: a short phrase, no quotes, no stop.
 * Null for anything that is not one, so the first reading stands.
 */
export function cleanTitle(reply: string): string | null {
  const line = reply
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (line === undefined) return null
  const bare = line
    .replace(/^["'`“”*\s]+|["'`“”*\s]+$/g, '')
    .replace(/[.]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (bare.length === 0 || bare.length > 64) return null
  const words = bare.split(' ')
  if (words.length > 10) return null
  if (/^(?:i |as an|sorry|here)/i.test(bare)) return null // not a title, a reply
  return bare.charAt(0).toUpperCase() + bare.slice(1)
}

// ---------------------------------------------------------------------------
// The instruments the band carries when no task is running: what the readout
// it replaces used to show, in the band's own chip language.
// ---------------------------------------------------------------------------

export type Meter = { lastIn: number; lastOut: number; total: number; tools: number }
export const NO_METER: Meter = { lastIn: 0, lastOut: 0, total: 0, tools: 0 }

/** Tokens as a reading: 940, 12.4k, 1.2M. */
export function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1_000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1_000).toFixed(n < 100_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/** Which request a title came from, so a late summary cannot land on a newer one. */
export function srcOf(text: string): string {
  return text.trim().replace(/\s+/g, ' ').slice(0, 48)
}

/**
 * Whether this band takes the row the old readout was asked for: only the
 * band it is set to replace, only while this one is drawing in its place.
 */
export function takesRow(args: {
  asked: string | undefined
  replaces: string
  hasSurvey: boolean
  isHidden: boolean
}): boolean {
  if (args.replaces === '' || args.asked === undefined) return false
  if (args.asked !== args.replaces) return false
  return !args.hasSurvey && !args.isHidden
}

// ---------------------------------------------------------------------------
// The band, as data. One reading of the session serves both ways the band is
// drawn: with a ring, a wheel and digit tiles where the app can draw them,
// and as three rows of cells in a terminal.
//
// The goal is the task's name and holds still. The steps turn under it.
// ---------------------------------------------------------------------------

/** A session's age in plain words: 43m, 4h 43m. */
export function fmtSession(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

const COUNT = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

/** What the wheel reads once the last step is in. */
export function delivered(steps: number): string {
  return steps <= 1 ? 'The step is delivered' : `All ${COUNT[steps] ?? steps} steps delivered`
}

/** `text` in at most `cells` cells, its end cut with an ellipsis. */
export function clipCells(text: string, cells: number): string {
  const all = Array.from(text)
  if (all.length <= cells) return text
  return cells <= 1 ? '…' : all.slice(0, cells - 1).join('') + '…'
}

/**
 * The plan as cells for a terminal: one to a step while they fit, else the
 * same run of cells filled by the fraction done.
 */
export function stepCells(a: { total: number; done: number; hasCurrent: boolean; most?: number }): {
  lit: string
  live: string
  dark: string
} {
  const most = Math.max(3, a.most ?? 10)
  const total = Math.max(1, a.total)
  const done = Math.max(0, Math.min(total, a.done))
  const n = Math.min(total, most)
  const lit = total <= most ? done : Math.min(n, Math.floor((done / total) * n))
  const live = a.hasCurrent && lit < n ? 1 : 0
  return { lit: '▰'.repeat(lit), live: '▰'.repeat(live), dark: '▱'.repeat(n - lit - live) }
}

/** Keep the parts that fit in `cells`, the least important dropped first, in their own order. */
export function fitParts<T extends { text: string; rank: number }>(parts: readonly T[], cells: number, between = 3): T[] {
  const kept = [...parts]
  const width = (): number =>
    kept.reduce((sum, p) => sum + Array.from(p.text).length, 0) + between * Math.max(0, kept.length - 1)
  while (kept.length > 0 && width() > cells) {
    let worst = 0
    for (let i = 1; i < kept.length; i++) if ((kept[i]?.rank ?? 0) >= (kept[worst]?.rank ?? 0)) worst = i
    kept.splice(worst, 1)
  }
  return kept
}

export type BandInput = {
  run: Run | null
  finished: Finished | null
  pause: Pause
  /** What the running tool is doing, in plain language. */
  nowLine: string | null
  waiting: Waiting | null
  /** Context used, as a whole percentage, or null where it is not known. */
  context: number | null
  sessionStartedAt: number
  now: number
  baselineMs: number
  /** Whether a model turn is running. */
  isWorking: boolean
  etaFloorMs: number
}

export type BandView = {
  mode: HudMode
  /** The task's goal: the one line that never moves. */
  goal: string
  total: number
  done: number
  /** How far the step in hand is, 0 to 1. */
  partial: number
  /** The step in hand, counted from one. */
  stepNo: number
  hasCurrent: boolean
  /** Where the wheel stands, so one turn can be told from the next. */
  index: number
  prev: string | null
  current: string
  next: string | null
  /** What Claude is doing in the step, or what it is waiting on. */
  nowLine: string
  /** The number on the tiles and the words that go with it; null where no estimate is shown. */
  tiles: { value: number; unit: string; label: string; lead: string; rest: string } | null
  ready: string
  readyLabel: string
  readyPhrase: string
  context: number | null
  isCritical: boolean
  /** Null while there is nothing to say: no reading, or one that is simply fine and unknown. */
  contextText: string | null
  sessionText: string
  action: { label: string; fill: string }
  isPrimary: boolean
}

const HAND_OFF = {
  label: 'Hand off',
  fill: 'Hand this off: say what is done and what is left, then carry the rest on in a fresh session.',
}

/** Minutes for the tiles, or hours once minutes would need a third digit. */
function onTiles(ms: number): { value: number; unit: string } {
  const mins = Math.max(1, Math.round(ms / 60_000))
  return mins > 99 ? { value: Math.max(2, Math.round(ms / 3_600_000)), unit: 'hr' } : { value: mins, unit: 'min' }
}

/** The band as it stands, or null when there is no task to show. */
export function bandView(i: BandInput): BandView | null {
  const pct = i.context
  const isCritical = pct !== null && contextLevel(pct) === 'critical'
  const contextText = pct === null ? null : isCritical ? `context ${pct}%, nearly full` : `context ${pct}%`
  const sessionText = fmtSession(i.sessionStartedAt > 0 ? i.now - i.sessionStartedAt : 0)

  if (i.run === null) {
    const f = i.finished
    if (f === null || i.now - f.at > DONE_SHOWS_FOR_MS) return null
    const at = fmtTimeOfDay(f.at)
    return {
      mode: 'done',
      goal: f.title ?? 'Task',
      total: f.stages,
      done: f.stages,
      partial: 0,
      stepNo: f.stages,
      hasCurrent: false,
      index: f.stages,
      prev: f.last ?? null,
      current: delivered(f.stages),
      next: null,
      nowLine: 'nothing skipped',
      tiles: { ...onTiles(f.actualMs), label: `taken, ${fmtSpan(f.estMs)} estimated`, lead: 'took', rest: fmtSpan(f.actualMs) },
      ready: at,
      readyLabel: 'finished',
      readyPhrase: `finished ${at}`,
      context: pct,
      isCritical,
      contextText,
      sessionText,
      action: isCritical ? HAND_OFF : { label: 'Open result', fill: 'Show me the result of that task and what changed.' },
      isPrimary: false,
    }
  }

  const run = i.run
  const { total, done, current } = planCounts(run.steps)
  const hasCurrent = currentOf(run.steps) >= 0
  const at = Math.max(0, Math.min(total - 1, current))
  const elapsed = stepElapsed(run, i.pause, i.now)
  const eta = estimate({
    steps: run.steps,
    durations: run.durations,
    baselineMs: i.baselineMs,
    stepElapsedMs: elapsed,
    nowMs: i.now,
  })
  const held = i.waiting === null ? 0 : i.now - i.waiting.since
  // Auto mode answers its own asks well inside the grace, so a fresh ask is
  // not a person waiting yet.
  const isAsking = i.waiting !== null && held >= GRACE_MS
  const isNeeds = isAsking || !i.isWorking
  const heldFor = isAsking ? held : i.pause.since === null ? 0 : i.now - i.pause.since
  const hasEta = eta.leftMs >= i.etaFloorMs
  const readyAt = fmtTimeOfDay(eta.doneAtMs)

  return {
    mode: isNeeds ? 'needs-you' : 'working',
    goal: run.title ?? run.steps[at]?.content ?? 'Task',
    total,
    done,
    partial: hasCurrent ? Math.min(0.95, elapsed / Math.max(1, eta.stepEstMs)) : 0,
    stepNo: Math.min(total, at + 1),
    hasCurrent,
    index: at,
    prev: at > 0 ? (run.steps[at - 1]?.content ?? null) : null,
    current: run.steps[at]?.content ?? 'Working',
    next: run.steps[at + 1]?.content ?? null,
    nowLine: isNeeds
      ? isAsking
        ? `Waiting on you: ${i.waiting?.label ?? 'an answer'}`
        : 'Waiting on you'
      : `${i.nowLine ?? 'Thinking'} · ${fmtSpan(elapsed)} of ~${fmtSpan(eta.stepEstMs)}`,
    tiles: hasEta
      ? {
          ...onTiles(eta.leftMs),
          // A wait too fresh to have a length is simply a pause.
          label: isNeeds ? (heldFor >= 1_000 ? `paused ${fmtSpan(heldFor)} ago` : 'paused') : `left, give or take ${eta.plusMinusMin}`,
          lead: isNeeds ? 'paused' : fmtLeft(eta.leftMs),
          rest: isNeeds ? (heldFor >= 1_000 ? fmtSpan(heldFor) : 'now') : 'left',
        }
      : null,
    ready: !hasEta ? '--' : isNeeds ? 'on hold' : readyAt,
    readyLabel: hasEta ? 'ready by' : 'no estimate yet',
    readyPhrase: !hasEta ? 'no estimate yet' : isNeeds ? 'ready on hold' : `ready ${readyAt} ±${eta.plusMinusMin}`,
    context: pct,
    isCritical,
    contextText,
    sessionText,
    action: isCritical ? HAND_OFF : isNeeds ? { label: 'Review', fill: '' } : { label: 'Details', fill: '' },
    isPrimary: isNeeds && !isCritical,
  }
}

/**
 * What the band says when no task is running: the session's own readings,
 * each with how soon it gives way as the band narrows.
 */
export function idleParts(a: { context: number | null; meter: Meter; sessionMs: number }): {
  text: string
  rank: number
  isAlert: boolean
}[] {
  const out: { text: string; rank: number; isAlert: boolean }[] = []
  if (a.context !== null) {
    const isAlert = contextLevel(a.context) === 'critical'
    out.push({ text: isAlert ? `context ${a.context}%, nearly full` : `context ${a.context}%`, rank: 0, isAlert })
  }
  if (a.meter.lastIn + a.meter.lastOut > 0) {
    out.push({ text: `last turn ${fmtTok(a.meter.lastIn)} in, ${fmtTok(a.meter.lastOut)} out`, rank: 3, isAlert: false })
  }
  if (a.meter.tools > 0) out.push({ text: `${a.meter.tools} call${a.meter.tools === 1 ? '' : 's'}`, rank: 2, isAlert: false })
  out.push({ text: fmtSession(a.sessionMs), rank: 1, isAlert: false })
  return out
}
