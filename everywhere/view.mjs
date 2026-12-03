// From a task read out of another tool to the band. Where the tool's agent
// keeps a plan, this is the band as Claude Code draws it, from the same model.
// Where it keeps none, the band says what is known and nothing else: the goal,
// what the agent says it is doing, how long it has been at it, and how full
// its context is. No step count and no time left are made up.

import {
  DEFAULT_STEP_MS,
  DONE_SHOWS_FOR_MS,
  NO_PAUSE,
  bandView,
  contextLevel,
  fmtSession,
  fmtSpan,
  fmtTimeOfDay,
  isPlanDone,
} from '../hooks/model.ts'
import { TURN_MS, orbitSvg, ringSvg, tilesSvg, wheelSvg, wheelWidth } from '../hooks/svg.ts'

/** @typedef {NonNullable<ReturnType<typeof import('./codex.mjs').codexSession>>} Session */
/** @typedef {import('../hooks/model.ts').BandView} BandView */

/** A running turn that has written nothing for this long has probably stopped to ask. */
export const QUIET_MS = 120_000
/** A running turn silent for this long is taken to have been abandoned. */
export const GONE_MS = 2 * 3_600_000

export const hasPlan = (/** @type {Session} */ s) => s.steps !== null && s.steps.length > 0

// ------------------------------------------------------------ words from outside

// A terminal's escape sequences: the kind that colours and moves the cursor,
// the kind that sets a title or a link, and the two-character kind.
const ESCAPES = /(?:\x1b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\x1b\]|\u009d)[^\x07\x1b\u009c]*(?:\x07|\x1b\\|\u009c)?|\x1b[@-Z\\-_]/g
// Control characters, and the marks that reorder what follows them on screen.
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g

/**
 * A task's words are written by an agent, out of whatever it has been reading.
 * Before any of them reach a terminal or a drawing they are made plain: one
 * line, with nothing in it that can move a cursor, recolour a screen, or show
 * as something other than what it is. Half a character (a cut through an
 * emoji) goes too, since a drawing that carries one cannot be read at all.
 */
export function plain(/** @type {string} */ text) {
  return text
    .replace(ESCAPES, '')
    .replace(/[\t\n\r\u2028\u2029]+/g, ' ')
    .replace(UNSEEN, '')
    .replace(/[\ud800-\udfff]/gu, '')
    .trim()
}

/** A task with every word in it made plain. Each surface draws from this, never from the reading itself. */
export function plainSession(/** @type {Session} */ s) {
  const or = (/** @type {string | null} */ text) => (text === null ? null : plain(text) || null)
  return {
    ...s,
    label: plain(s.label),
    goal: plain(s.goal) || plain(s.label),
    ask: or(s.ask),
    steps: s.steps === null ? null : s.steps.map((step, i) => ({ ...step, content: plain(step.content) || `Step ${i + 1}` })),
    trail: s.trail.map((h) => ({ ...h, text: plain(h.text), did: or(h.did), next: or(h.next) })).filter((h) => h.text !== ''),
    nowLine: or(s.nowLine),
    asked: s.asked === null ? null : plain(s.asked) || 'an answer',
    counts: s.counts.map(plain).filter((c) => c !== ''),
  }
}

/** Whether a session has anything to show at `now`. */
export function isLive(/** @type {Session} */ s, /** @type {number} */ now) {
  if (s.endedAt !== null) return now - s.endedAt <= DONE_SHOWS_FOR_MS
  return now - s.updatedAt <= GONE_MS
}

/** Minutes for the tiles, or hours once minutes would need a third digit. */
function onTiles(/** @type {number} */ ms) {
  const mins = Math.max(0, Math.round(ms / 60_000))
  return mins > 99 ? { value: Math.max(2, Math.round(ms / 3_600_000)), unit: 'hr' } : { value: mins, unit: 'min' }
}

/** @returns {BandView | null} */
function planView(/** @type {Session} */ s, /** @type {number} */ now) {
  const steps = s.steps ?? []
  const startedAt = s.planStartedAt || s.startedAt
  const isOver = s.endedAt !== null
  const common = {
    context: s.context,
    sessionStartedAt: s.startedAt,
    now,
    baselineMs: DEFAULT_STEP_MS,
    etaFloorMs: 0,
  }
  if (s.endedAt !== null && isPlanDone(steps)) {
    return bandView({
      ...common,
      run: null,
      finished: {
        at: s.endedAt,
        actualMs: Math.max(0, s.endedAt - startedAt),
        estMs: steps.length * DEFAULT_STEP_MS,
        title: s.goal,
        stages: steps.length,
        last: steps.at(-1)?.content ?? null,
      },
      pause: NO_PAUSE,
      nowLine: null,
      waiting: null,
      isWorking: false,
    })
  }
  if (s.endedAt !== null && now - s.endedAt > DONE_SHOWS_FOR_MS) return null
  return bandView({
    ...common,
    run: { steps, title: s.goal, startedAt, stepStartedAt: s.stepStartedAt || startedAt, durations: s.durations, estAtStart: 0 },
    finished: null,
    // A turn that ended with steps still open is a plan on hold.
    pause: s.endedAt === null ? NO_PAUSE : { stepMs: 0, planMs: 0, since: s.endedAt },
    nowLine: s.nowLine,
    waiting: s.asked === null ? null : { label: s.asked, since: s.updatedAt },
    isWorking: !isOver && now - s.updatedAt < QUIET_MS,
  })
}

/** @returns {BandView | null} */
function openView(/** @type {Session} */ s, /** @type {number} */ now) {
  const isOver = s.endedAt !== null
  const end = s.endedAt ?? now
  const elapsed = Math.max(0, end - s.startedAt)
  const quiet = isOver ? 0 : Math.max(0, now - s.updatedAt)
  const isStopped = isOver && s.wasAborted
  const isDone = isOver && !s.wasAborted
  const mode = isDone ? 'done' : isStopped || s.asked !== null || quiet >= QUIET_MS ? 'needs-you' : 'working'
  const last = s.trail.at(-1) ?? null
  const before = s.trail.at(-2) ?? null
  const pct = s.context
  const isCritical = pct !== null && contextLevel(pct) === 'critical'
  const at = fmtTimeOfDay(isOver ? end : s.startedAt)
  const seen = Math.max(1, s.trail.length)

  return {
    mode,
    goal: s.goal,
    total: seen,
    done: isDone ? seen : seen - 1,
    partial: 0,
    stepNo: seen,
    hasCurrent: !isOver,
    index: s.trail.length,
    prev: before === null ? null : (before.did ?? before.text),
    current: isDone ? (last?.did ?? last?.text ?? 'Finished') : (last?.text ?? s.ask ?? 'Working'),
    next: isOver ? null : (last?.next ?? null),
    nowLine: isDone
      ? `Finished in ${fmtSpan(elapsed)}`
      : isStopped
        ? `Stopped after ${fmtSpan(elapsed)}`
        : s.asked !== null
          ? `Waiting on you: ${s.asked}`
          : quiet >= QUIET_MS
            ? `Quiet for ${fmtSpan(quiet)}: it may be waiting on you`
            : `${s.nowLine ?? 'Thinking'} · ${fmtSpan(elapsed)}`,
    tiles: { ...onTiles(elapsed), label: isOver ? 'taken' : 'so far', lead: isOver ? 'took' : 'running', rest: fmtSpan(elapsed) },
    ready: at,
    readyLabel: isDone ? 'finished' : isStopped ? 'stopped' : 'started',
    readyPhrase: `${isDone ? 'finished' : isStopped ? 'stopped' : 'started'} ${at}`,
    context: pct,
    isCritical,
    contextText: pct === null ? null : isCritical ? `context ${pct}%, nearly full` : `context ${pct}%`,
    sessionText: fmtSession(elapsed),
    action: { label: '', fill: '' },
    isPrimary: false,
  }
}

/** The band for a session at `now`, or null when it has nothing to show. */
export function viewOf(/** @type {Session} */ s, /** @type {number} */ now) {
  if (!isLive(s, now)) return null
  return hasPlan(s) ? planView(s, now) : openView(s, now)
}

// ------------------------------------------------------------ the drawn parts

/**
 * What a drawing last showed and when it changed, so the one that follows a
 * change can carry the turn. Kept by the caller between ticks.
 * @typedef {{ index: number, rollFrom: number, rollAt: number, mins: number | null, minsFrom: number | null, minsAt: number }} Motion
 */

/**
 * Everything a surface needs to draw one band: the three drawings in both
 * palettes, the words that sit among them, and a key per drawing that only
 * changes when the drawing must be replaced. A surface that keeps a drawing
 * until its key changes lets every animation run to its end.
 *
 * @param {Session} s
 * @param {BandView} v
 * @param {number} now
 * @param {Map<string, Motion>} motions
 * @param {number} others  how many more tasks the same tool has running
 */
export function partsOf(s, v, now, motions, others = 0) {
  const tone = v.mode === 'done' ? 'done' : v.mode === 'needs-you' ? 'needs' : 'working'
  const isOpen = !hasPlan(s)
  const minutes = v.tiles?.value ?? null
  let m = motions.get(s.id)
  if (m === undefined) {
    m = { index: v.index, rollFrom: v.index, rollAt: 0, mins: minutes, minsFrom: null, minsAt: 0 }
    motions.set(s.id, m)
  }
  if (m.index !== v.index) {
    m.rollFrom = m.index
    m.index = v.index
    m.rollAt = now
  }
  if (m.mins !== minutes) {
    m.minsFrom = m.mins
    m.mins = minutes
    m.minsAt = now
  }
  const turned = now - m.rollAt
  const rolled = now - m.minsAt
  const isBack = m.index < m.rollFrom

  const names = isOpen ? [v.current, v.prev ?? '', v.next ?? ''] : (s.steps ?? []).map((x) => x.content)
  const width = wheelWidth(names, 340)
  /** @type {{ top: string, bottom: string } | 'check'} */
  const centre =
    v.mode === 'done'
      ? 'check'
      : !isOpen
        ? { top: String(v.stepNo), bottom: `of ${v.total}` }
        : v.context !== null
          ? { top: String(v.context), bottom: '% full' }
          : s.stepsSoFar !== null && s.stepsSoFar > 0
            ? { top: String(Math.min(999, s.stepsSoFar)), bottom: s.stepsSoFar === 1 ? 'step' : 'steps' }
            : { top: '', bottom: '' }
  const isOrbiting = isOpen && v.mode === 'working'
  // With no steps to count the ring is one track: empty while the work goes on, whole once it is done.
  const ring = isOpen ? { total: 1, done: v.mode === 'done' ? 1 : 0, partial: 0 } : { total: v.total, done: v.done, partial: v.partial }

  const art = (/** @type {'dark' | 'light'} */ scheme) => ({
    ring: ringSvg({ ...ring, tone, scheme, context: v.context, isCritical: v.isCritical, centre }),
    // With no steps to count, a comet rides the ring for as long as the work goes on.
    orbit: isOrbiting ? orbitSvg({ tone, scheme }) : null,
    wheel: wheelSvg({
      width,
      prev: v.prev,
      current: v.current,
      next: v.next,
      tone,
      scheme,
      turn: turned < TURN_MS ? { sinceMs: turned, isBack } : null,
    }),
    tiles:
      v.tiles === null
        ? null
        : tilesSvg({ value: v.tiles.value, from: rolled < TURN_MS ? m.minsFrom : null, sinceMs: rolled, tone, scheme }),
  })

  const said = isOpen && v.context !== null && !v.isCritical ? [] : v.contextText !== null && !v.isCritical ? [v.contextText] : []
  const meta = [s.label, ...said, ...s.counts, ...(others > 0 ? [`+${others} more running`] : [])].join(' · ')

  return {
    mode: v.mode,
    tone,
    keys: {
      ring: [ring.total, ring.done, Math.round(ring.partial * 60), tone, v.context, v.isCritical, JSON.stringify(centre)].join('|'),
      orbit: isOrbiting ? tone : '',
      wheel: [width, v.prev, v.current, v.next, tone, m.rollAt].join('|'),
      tiles: v.tiles === null ? '' : [v.tiles.value, tone, m.minsAt].join('|'),
    },
    dark: art('dark'),
    light: art('light'),
    wheelWidth: width,
    goal: v.goal,
    meta,
    alert: v.isCritical ? v.contextText : null,
    now: v.nowLine,
    unit: v.tiles?.unit ?? '',
    tilesLabel: v.tiles?.label ?? '',
    ready: v.ready,
    readyLabel: v.readyLabel,
    alt:
      `${s.label}: ${v.goal}. ${v.prev === null ? '' : `Before: ${v.prev}. `}Now: ${v.current}.` +
      `${v.next === null ? '' : ` Next: ${v.next}.`} ${v.nowLine}.`,
  }
}
