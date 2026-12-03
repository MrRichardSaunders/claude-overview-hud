import type {
  BoxProps,
  ElementConstructor,
  EngineInterface,
  Register,
  RenderElement,
  SvgProps,
  TextProps,
} from 'claude-code'

import {
  DONE_SHOWS_FOR_MS,
  GRACE_MS,
  NO_METER,
  NO_PAUSE,
  advancePlan,
  bandView,
  blendEstimate,
  callInput,
  cleanTitle,
  clipCells,
  currentOf,
  estimate,
  fitParts,
  goalFromPrompt,
  idleParts,
  isPlanAdvance,
  isPlanDone,
  nowText,
  parsePlan,
  planCounts,
  recoverRun,
  ringGlyph,
  runElapsed,
  srcOf,
  stepCells,
  stepElapsed,
  takesRow,
  titlePrompt,
  type BandView,
  type Finished,
  type Meter,
  type Pause,
  type Run,
  type Step,
  type Waiting,
} from './model'
import {
  RING,
  RULE_H,
  TILES_H,
  TILES_W,
  TURN_MS,
  WHEEL_H,
  redHex,
  ringSvg,
  ruleSvg,
  tilesSvg,
  toneHex,
  wheelSvg,
  wheelWidth,
  type Scheme,
  type Tone,
} from './svg'

// Everything the band draws from lives in $.state, so a hot reload of this
// file keeps the run, its timings and the paused clock.
const RUN = { plugin: 'ember-hud', key: 'run' } as const
const PAUSE = { plugin: 'ember-hud', key: 'pause' } as const
const NOW = { plugin: 'ember-hud', key: 'now' } as const
const WAITING = { plugin: 'ember-hud', key: 'waiting' } as const
const TITLE = { plugin: 'ember-hud', key: 'title' } as const
const ROLL = { plugin: 'ember-hud', key: 'roll' } as const
const MINS = { plugin: 'ember-hud', key: 'mins' } as const
const METER = { plugin: 'ember-hud', key: 'meter' } as const
const CTX = { plugin: 'ember-hud', key: 'ctx' } as const
const STARTED_AT = { plugin: 'ember-hud', key: 'startedAt' } as const
const IS_HIDDEN = { plugin: 'ember-hud', key: 'isHidden' } as const
const FINISHED = { plugin: 'ember-hud', key: 'finished' } as const

/** Carried between sessions: what one step has cost on average so far. */
const BASELINE = 'baselineStepMs'

/** Below this many cells the drawn band gives way to the three rows. */
const DRAWN_FROM = 72

/**
 * Name the task, and carry the name into a run already in flight.
 * A summary lands only on the request it was made from, so one that arrives
 * late never names the request that has since replaced it.
 */
async function setTitle(
  $: EngineInterface,
  text: string,
  isSummary: boolean,
  src: string,
): Promise<void> {
  for (;;) {
    const { value = null, version } = await $.state.get(TITLE)
    if (isSummary && (value === null || value.src !== src || value.isSummary)) return
    if ((await $.state.set(TITLE, { text, isSummary, src }, { ifVersion: version })).isSet) break
  }
  for (;;) {
    const { value: run = null, version } = await $.state.get(RUN)
    if (run === null) return
    if ((await $.state.set(RUN, { ...run, title: text }, { ifVersion: version })).isSet) return
  }
}

/**
 * The band's first line is the goal, so the request is condensed by one small
 * model call: out of band, cheap, capped and time-boxed, and the first reading
 * stands wherever it does not answer in a title's shape.
 */
async function summarizeTitle($: EngineInterface, request: string): Promise<void> {
  const r = await $.model.complete({
    model: 'haiku',
    effort: 'low',
    maxTokens: 32,
    timeoutMs: 20_000,
    system:
      'You name a task from the request that asked for it. Answer with the goal alone, ' +
      'three to seven words, a noun phrase, no quotes, no final stop, no preamble. ' +
      'Say what the request is for, never its opening words back.',
    prompt: titlePrompt(request),
  })
  if (!r.isAnswered) return
  const title = cleanTitle(r.text)
  if (title !== null) await setTitle($, title, true, srcOf(request))
}

/**
 * Fold a running wait into the totals; answers the pause as it now stands.
 * A wait shorter than the grace was nobody's: auto mode settled it.
 */
async function settlePause($: EngineInterface, at: number): Promise<Pause> {
  for (;;) {
    const { value = NO_PAUSE, version } = await $.state.get(PAUSE)
    if (value.since === null) return value
    const held = Math.max(0, at - value.since)
    const next: Pause =
      held < GRACE_MS
        ? { ...value, since: null }
        : { stepMs: value.stepMs + held, planMs: value.planMs + held, since: null }
    if ((await $.state.set(PAUSE, next, { ifVersion: version })).isSet) return next
  }
}

/** Stop the clock: Claude is waiting on the person. */
async function beginPause($: EngineInterface, at: number): Promise<void> {
  for (;;) {
    const { value = NO_PAUSE, version } = await $.state.get(PAUSE)
    if (value.since !== null) return
    if ((await $.state.set(PAUSE, { ...value, since: at }, { ifVersion: version })).isSet) return
  }
}

/**
 * Move the instruments on. `lastIn` and `lastOut` are readings and replace
 * what was there; `total` and `tools` are counts and add to it.
 */
async function bumpMeter($: EngineInterface, add: Partial<Meter>): Promise<void> {
  for (;;) {
    const { value = NO_METER, version } = await $.state.get(METER)
    const next: Meter = {
      lastIn: add.lastIn ?? value.lastIn,
      lastOut: add.lastOut ?? value.lastOut,
      total: value.total + (add.total ?? 0),
      tools: value.tools + (add.tools ?? 0),
    }
    if ((await $.state.set(METER, next, { ifVersion: version })).isSet) return
  }
}

/**
 * Fold a new task list into the run: start it, move the step on (recording
 * what the finished step really cost), or close it out.
 */
async function applyPlan(
  $: EngineInterface,
  steps: Step[] | null,
  advanceInput: unknown,
  t: number,
): Promise<void> {
  const pause = await settlePause($, t)
  const { value: prev = null } = await $.state.get(RUN)
  const next: Step[] | null =
    steps ?? (prev !== null && advanceInput !== null ? advancePlan(prev.steps, advanceInput) : null)
  if (next === null) return

  const baseline = Number((await $.store.get(BASELINE)) ?? 0)

  if (prev === null) {
    const est = estimate({ steps: next, durations: [], baselineMs: baseline, stepElapsedMs: 0, nowMs: t })
    const { value: named = null } = await $.state.get(TITLE)
    await $.state.set(RUN, {
      steps: next,
      title: named?.text ?? null,
      startedAt: t,
      stepStartedAt: t,
      durations: [],
      estAtStart: est.leftMs,
    } satisfies Run)
    await $.state.set(PAUSE, NO_PAUSE)
    await $.state.set(FINISHED, null)
    await $.state.set(ROLL, null)
    await $.state.set(MINS, null)
    return
  }

  const wasDone = planCounts(prev.steps).done
  const isDone = planCounts(next).done
  const moved = isDone > wasDone || currentOf(prev.steps) !== currentOf(next)
  const durations = [...prev.durations]

  if (isDone > wasDone) {
    // A step closed: what it really cost, waiting time taken out.
    const cost = Math.max(1_000, stepElapsed(prev, pause, t))
    const closed = isDone - wasDone
    for (let i = 0; i < closed; i++) durations.push(cost / closed)
    const blended = blendEstimate(baseline, durations)
    await $.store.set(BASELINE, Math.round(baseline === 0 ? blended : baseline * 0.6 + blended * 0.4))
  }

  const run: Run = { ...prev, steps: next, durations, stepStartedAt: moved ? t : prev.stepStartedAt }

  if (isPlanDone(next)) {
    await $.state.set(FINISHED, {
      at: t,
      actualMs: runElapsed(run, pause, t),
      estMs: prev.estAtStart,
      title: run.title,
      stages: next.length,
      last: next[next.length - 1]?.content ?? null,
    } satisfies Finished)
    await $.state.set(RUN, null)
    await $.state.set(PAUSE, NO_PAUSE)
    // The wheel turns once more, from the last step to the word that it is done.
    await $.state.set(ROLL, { from: next.length - 1, to: next.length, at: t })
    await $.state.set(MINS, null)
    return
  }

  await $.state.set(RUN, run)
  if (moved) {
    await $.state.set(PAUSE, { stepMs: 0, planMs: pause.planMs, since: null })
    // The wheel turns from the step it was on to the one it is on now.
    const from = planCounts(prev.steps).current
    const to = planCounts(next).current
    if (from !== to) await $.state.set(ROLL, { from, to, at: t })
  }
}

/**
 * A mod that loads mid-session starts blank: catch up from the session's own
 * rows, so the band shows the task already in flight instead of nothing.
 * A recovered run carries no timings, so its clock starts here.
 */
async function recover($: EngineInterface): Promise<void> {
  const { value: run = null } = await $.state.get(RUN)
  if (run !== null) return // a reload: what the mod already knew still stands
  const rows = await $.session.messages({ last: 80 })
  if (!Array.isArray(rows)) return
  const found = recoverRun(rows)
  if (found === null) return
  const t = await $.clock.now()
  const est = estimate({ steps: found.steps, durations: [], baselineMs: 0, stepElapsedMs: 0, nowMs: t })
  await $.state.set(RUN, {
    steps: found.steps,
    title: found.title,
    startedAt: t,
    stepStartedAt: t,
    durations: [],
    estAtStart: est.leftMs,
  })
  await $.state.set(PAUSE, NO_PAUSE)
  await $.state.set(FINISHED, null)
  if (found.title !== null) {
    await setTitle($, goalFromPrompt(found.title) ?? found.title, false, srcOf(found.title))
    const raw = found.title
    $.clock.after(100, () => void summarizeTitle($, raw).catch(() => {}))
  }
  $.ui.invalidate('ui.render')
}

/**
 * Fold one plan tool's call into the run and say what it was. The call is
 * read as plain data: its shape differs from one plan tool to the next.
 */
async function readPlan($: EngineInterface, call: object): Promise<void> {
  const t = await $.clock.now()
  const all = call as Record<string, unknown>
  const tool = String(all.tool ?? '')
  const input = callInput(all)
  await applyPlan($, parsePlan(tool, input), isPlanAdvance(tool, input) ? input : null, t)
  await $.state.set(NOW, 'Updating the plan')
  $.ui.invalidate('ui.render')
}

/**
 * The digits roll when the number changes, and a drawing cannot remember what
 * it showed before: so the number, its last value and the moment it changed
 * are kept here, by the clock, where a render hook may not write.
 */
async function trackMinutes($: EngineInterface, run: Run): Promise<void> {
  const t = await $.clock.now()
  const { value: pause = NO_PAUSE } = await $.state.get(PAUSE)
  const view = bandView({
    run,
    finished: null,
    pause,
    nowLine: null,
    waiting: null,
    context: null,
    sessionStartedAt: 0,
    now: t,
    baselineMs: Number((await $.store.get(BASELINE)) ?? 0),
    isWorking: true,
    etaFloorMs: 0,
  })
  const value = view?.tiles?.value
  if (value === undefined) return
  const { value: was = null, version } = await $.state.get(MINS)
  if (was !== null && was.to === value) return
  await $.state.set(MINS, { from: was === null ? null : was.to, to: value, at: t }, { ifVersion: version })
}

// ---------------------------------------------------------------- drawing
// The functions below build trees and nothing else: they are handed the
// surface's own elements, never the engine.

type Kit = { Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps> }
type DrawnKit = Kit & { Svg: ElementConstructor<SvgProps> }
type Hues = { tone: string; red: string }

/** A turn in progress is drawn to the nearest twentieth of a second, to spare the redraws. */
const coarse = (ms: number): number => Math.floor(Math.max(0, ms) / 50) * 50

/**
 * No task: the band thins to one quiet line of the session's own readings.
 * Nothing is said about status while all is well.
 */
function drawIdle(
  kit: Kit,
  parts: readonly { text: string; rank: number; isAlert: boolean }[],
  columns: number,
  red: string,
): RenderElement {
  const { Box, Text } = kit
  const inner = Math.max(8, columns - 2)
  const kept = fitParts(parts, Math.max(0, inner - 20))
  return (
    <Box key="ember-hud" flexDirection="row" paddingX={1} gap={1} alignItems="center" flexWrap="nowrap" overflow="hidden">
      <Box key="mark" flexShrink={0}>
        <Text dimColor mono wrap="truncate-end">
          ○
        </Text>
      </Box>
      <Box key="idle" flexGrow={1} flexShrink={1} minWidth={0}>
        <Text dimColor wrap="truncate-end">
          No task running
        </Text>
      </Box>
      {kept.map((p, i) => (
        <Box key={`i${i}`} flexDirection="row" gap={1} flexWrap="nowrap" flexShrink={0}>
          {i > 0 && (
            <Text dimColor wrap="truncate-end">
              ·
            </Text>
          )}
          {p.isAlert ? (
            <Text color={red} weight="semibold" tabular wrap="truncate-end">
              {p.text}
            </Text>
          ) : (
            <Text dimColor tabular wrap="truncate-end">
              {p.text}
            </Text>
          )}
        </Box>
      ))}
    </Box>
  )
}

/**
 * Three rows of cells, for a terminal and for anywhere too narrow to draw in.
 * The goal holds the first row. The step in hand has the second to itself, so
 * what Claude is doing is never the part that gets cut. The next step waits
 * on the third.
 */
function drawRows(
  kit: Kit,
  v: BandView,
  columns: number,
  hues: Hues,
  action: RenderElement | null,
  actionCells: number,
): RenderElement {
  const { Box, Text } = kit
  const inner = Math.max(8, columns - 2)
  const count = `${v.stepNo}/${v.total}`
  const cells = stepCells({ total: v.total, done: v.done, hasCurrent: v.hasCurrent, most: inner < 40 ? 5 : 10 })
  const gutter = Math.max(Array.from(cells.lit + cells.live + cells.dark).length, 2 + count.length) + 2

  // The first row is ruled like a board: time left, when, context. Each cell
  // gives way whole, the least needed first, before the goal is squeezed.
  const cluster = fitParts(
    [
      ...(v.tiles === null ? [] : [{ id: 'left', text: `│ ${v.tiles.lead} ${v.tiles.rest}`, rank: 0 }]),
      { id: 'ready', text: `│ ${v.readyPhrase}`, rank: 1 },
      ...(v.contextText === null ? [] : [{ id: 'context', text: `│ ${v.contextText}`, rank: 2 }]),
    ],
    inner - gutter - actionCells - 16,
    1,
  )
  const isDone = v.mode === 'done'
  const third = isDone ? (v.prev === null ? '' : `✓ ${v.prev}`) : v.next === null ? '' : `○ ${v.next}`
  // The step keeps its name whole while there is room for what it is doing
  // beside it; in a narrow band the name alone is cut to what is there.
  const room = inner - gutter - 4
  const step = clipCells(v.current, Math.max(3, room >= 30 ? room - 14 : room))
  const ring = isDone ? '●' : ringGlyph(v.total === 0 ? 0 : (v.done + v.partial) / v.total)

  return (
    <Box key="ember-hud" flexDirection="column" paddingX={1}>
      <Box key="row1" flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap" overflow="hidden">
        <Box key="count" width={gutter} flexDirection="row" gap={1} flexWrap="nowrap" flexShrink={0}>
          <Text color={hues.tone} bold mono wrap="truncate-end">
            {ring}
          </Text>
          <Text color={hues.tone} bold tabular wrap="truncate-end">
            {count}
          </Text>
        </Box>
        <Box key="goal" flexGrow={1} flexShrink={1} minWidth={0}>
          <Text weight="semibold" wrap="truncate-end">
            {v.goal}
          </Text>
        </Box>
        {cluster.map((c) => (
          <Box key={c.id} flexDirection="row" gap={1} flexWrap="nowrap" flexShrink={0}>
            <Text dimColor mono wrap="truncate-end">
              │
            </Text>
            {c.id === 'left' && v.tiles !== null && (
              <Text color={hues.tone} bold tabular wrap="truncate-end">
                {v.tiles.lead}
              </Text>
            )}
            {c.id === 'left' && v.tiles !== null && (
              <Text dimColor tabular wrap="truncate-end">
                {v.tiles.rest}
              </Text>
            )}
            {c.id === 'ready' && (
              <Text tabular wrap="truncate-end">
                {v.readyPhrase}
              </Text>
            )}
            {c.id === 'context' && v.isCritical && (
              <Text color={hues.red} weight="semibold" tabular wrap="truncate-end">
                {v.contextText ?? ''}
              </Text>
            )}
            {c.id === 'context' && !v.isCritical && (
              <Text dimColor tabular wrap="truncate-end">
                {v.contextText ?? ''}
              </Text>
            )}
          </Box>
        ))}
        {action !== null && (
          <Box key="actbox" flexShrink={0}>
            {action}
          </Box>
        )}
      </Box>
      <Box key="row2" flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap" overflow="hidden">
        <Box key="cells" width={gutter} flexDirection="row" flexWrap="nowrap" flexShrink={0}>
          {cells.lit !== '' && (
            <Text color={hues.tone} mono wrap="truncate-end">
              {cells.lit}
            </Text>
          )}
          {cells.live !== '' && (
            <Text color={hues.tone} bold mono wrap="truncate-end">
              {cells.live}
            </Text>
          )}
          {cells.dark !== '' && (
            <Text dimColor mono wrap="truncate-end">
              {cells.dark}
            </Text>
          )}
        </Box>
        <Box key="step" flexDirection="row" gap={1} flexWrap="nowrap" flexShrink={0}>
          <Text color={hues.tone} bold mono wrap="truncate-end">
            ●
          </Text>
          <Text weight="semibold" wrap="truncate-end">
            {step}
          </Text>
        </Box>
        <Box key="now" flexDirection="row" gap={1} flexWrap="nowrap" flexGrow={1} flexShrink={1} minWidth={0}>
          <Text dimColor wrap="truncate-end">
            ·
          </Text>
          {v.mode === 'needs-you' ? (
            <Text color={hues.tone} tabular wrap="truncate-end">
              {v.nowLine}
            </Text>
          ) : (
            <Text dimColor tabular wrap="truncate-end">
              {v.nowLine}
            </Text>
          )}
        </Box>
      </Box>
      <Box key="row3" flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap" overflow="hidden">
        <Box key="pad" width={gutter} flexShrink={0}>
          <Text wrap="truncate-end"> </Text>
        </Box>
        <Box key="next" flexGrow={1} flexShrink={1} minWidth={0}>
          <Text dimColor wrap="truncate-end">
            {third}
          </Text>
        </Box>
        <Box key="session" flexShrink={0}>
          <Text dimColor tabular wrap="truncate-end">
            {v.sessionText}
          </Text>
        </Box>
      </Box>
    </Box>
  )
}

/**
 * The drawn band, where the app can draw: the ring, the goal held still over
 * the wheel of steps, then the board's columns. The drawn parts have sizes of
 * their own and the app's layout places them, since a mod is not told how
 * wide it is in pixels: so nothing here depends on that width, and the text
 * that changes every second is the app's own, which cuts itself to fit.
 */
function drawBand(
  kit: DrawnKit,
  v: BandView,
  columns: number,
  hues: Hues,
  art: { ring: string; wheel: string; wheelWidth: number; tiles: string | null; rule: string },
  action: RenderElement,
): RenderElement {
  const { Box, Text, Svg } = kit
  const hasBoard = columns >= 92 && art.tiles !== null && v.tiles !== null
  const hasReady = columns >= 110
  const hasMeta = columns >= 84
  const meta = v.contextText === null ? v.sessionText : `${v.contextText} · ${v.sessionText}`
  const wheelAlt = `${v.prev === null ? '' : `Done: ${v.prev}. `}Now: ${v.current}.${v.next === null ? '' : ` Next: ${v.next}.`}`
  const ringAlt = `Step ${v.stepNo} of ${v.total}${v.context === null ? '' : `, context ${v.context} percent`}`

  return (
    <Box key="ember-hud" flexDirection="row" paddingX={1} gap={2} alignItems="center" flexWrap="nowrap" overflow="hidden">
      <Box key="ring" flexShrink={0}>
        <Svg source={art.ring} alt={ringAlt} width={RING} height={RING} />
      </Box>
      <Box key="what" flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden">
        <Box key="goalrow" flexDirection="row" gap={2} alignItems="center" flexWrap="nowrap">
          <Box key="goal" flexGrow={1} flexShrink={1} minWidth={0}>
            <Text weight="semibold" wrap="truncate-end">
              {v.goal}
            </Text>
          </Box>
          {hasMeta && v.isCritical && (
            <Box key="meta" flexDirection="row" gap={1} flexWrap="nowrap" flexShrink={0}>
              <Text color={hues.red} weight="semibold" size="caption" tabular wrap="truncate-end">
                {v.contextText ?? ''}
              </Text>
              <Text dimColor size="caption" tabular wrap="truncate-end">
                {`· ${v.sessionText}`}
              </Text>
            </Box>
          )}
          {hasMeta && !v.isCritical && (
            <Box key="meta" flexShrink={0}>
              <Text dimColor size="caption" tabular wrap="truncate-end">
                {meta}
              </Text>
            </Box>
          )}
        </Box>
        <Box key="steps" flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap">
          <Box key="wheel" flexShrink={0}>
            <Svg source={art.wheel} alt={wheelAlt} width={art.wheelWidth} height={WHEEL_H} />
          </Box>
          <Box key="now" flexGrow={1} flexShrink={1} minWidth={0}>
            {v.mode === 'needs-you' ? (
              <Text color={hues.tone} size="footnote" tabular wrap="truncate-end">
                {v.nowLine}
              </Text>
            ) : (
              <Text dimColor size="footnote" tabular wrap="truncate-end">
                {v.nowLine}
              </Text>
            )}
          </Box>
        </Box>
      </Box>
      {hasBoard && (
        <Box key="rule1" flexShrink={0}>
          <Svg source={art.rule} alt="divider" width={1} height={RULE_H} />
        </Box>
      )}
      {hasBoard && art.tiles !== null && v.tiles !== null && (
        <Box key="left" flexDirection="column" flexShrink={0}>
          <Box key="leftvalue" flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap">
            <Svg
              source={art.tiles}
              alt={`${v.tiles.value} ${v.tiles.unit === 'hr' ? 'hours' : 'minutes'}`}
              width={TILES_W}
              height={TILES_H}
            />
            <Text dimColor size="footnote" wrap="truncate-end">
              {v.tiles.unit}
            </Text>
          </Box>
          {v.mode === 'needs-you' ? (
            <Text color={hues.tone} size="caption" tabular wrap="truncate-end">
              {v.tiles.label}
            </Text>
          ) : (
            <Text dimColor size="caption" tabular wrap="truncate-end">
              {v.tiles.label}
            </Text>
          )}
        </Box>
      )}
      {hasBoard && hasReady && (
        <Box key="rule2" flexShrink={0}>
          <Svg source={art.rule} alt="divider" width={1} height={RULE_H} />
        </Box>
      )}
      {hasBoard && hasReady && (
        <Box key="ready" flexDirection="column" flexShrink={0}>
          <Text size="heading" tabular wrap="truncate-end">
            {v.ready}
          </Text>
          <Text dimColor size="caption" wrap="truncate-end">
            {v.readyLabel}
          </Text>
        </Box>
      )}
      <Box key="actbox" flexShrink={0}>
        {action}
      </Box>
    </Box>
  )
}

export const register: Register = (on, options) => {
  const etaFloorMs = Math.max(0, Number(options.etaFloorSeconds ?? 0) * 1000)
  const replaces = String(options.replacesBand ?? '').trim()
  const pinned = String(options.appearance ?? 'auto')
  const scheme: Scheme = pinned === 'light' || pinned === 'dark' ? pinned : 'auto'

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'ember-hud',
      description: 'Show or hide the Ember task HUD above the prompt',
    })
    const usage = await $.session.usage()
    await $.state.set(STARTED_AT, usage.startedAt)
    await $.state.set(CTX, {
      tokens: usage.context.tokens,
      window: usage.context.window,
      percent: usage.context.percent,
    })
    await recover($).catch(() => {}) // a blank band is no reason to fail the start
    // The band carries a live elapsed and a live ETA. A repaint reuses the
    // last answer, so the clock is what asks for a fresh one: every second
    // while a task runs, and every fifth while the band is only instruments,
    // whose one live reading is the session's own age.
    let tick = 0
    $.clock.every(1000, async () => {
      tick++
      const { value: hidden = false } = await $.state.get(IS_HIDDEN)
      if (hidden) return
      const { value: run = null } = await $.state.get(RUN)
      if (run !== null) await trackMinutes($, run).catch(() => {})
      if (run !== null || tick % 5 === 0) $.ui.invalidate('ui.render')
    })
    return next(e)
  })

  on('command.run', { command: 'ember-hud' }, async ($, e, next) => {
    let hidden = false
    for (;;) {
      const { value = false, version } = await $.state.get(IS_HIDDEN)
      hidden = !value
      if ((await $.state.set(IS_HIDDEN, hidden, { ifVersion: version })).isSet) break
    }
    return { text: hidden ? 'Ember HUD hidden.' : 'Ember HUD showing.' }
  })

  on('session.measure', async ($, e, next) => {
    await $.state.set(CTX, {
      tokens: e.context.tokens,
      window: e.context.window,
      percent: e.context.percent,
    })
    return next(e)
  })

  // The task's name is the goal of the request, not the request itself: a
  // first reading now, a model's one-line summary of it a moment later.
  on('prompt.submit', async ($, e, next) => {
    const text = String(e.text ?? '')
    if (text.trim().length > 0) {
      const first = goalFromPrompt(text)
      await setTitle($, first ?? 'Task', false, srcOf(text))
      // Outside the hook: a prompt never waits on a call of the band's.
      $.clock.after(100, () => void summarizeTitle($, text).catch(() => {}))
    }
    return next(e)
  }).catch(($, e, next) => next(e)) // the HUD never holds up a prompt

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const t = await $.clock.now()
    await settlePause($, t) // the wait on the person is over
    await $.state.set(WAITING, null)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const t = await $.clock.now()
    await $.state.set(NOW, null)
    const u = e.usage
    if (u !== undefined && u !== null) {
      const input =
        (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      const output = u.output_tokens ?? 0
      await bumpMeter($, { lastIn: input, lastOut: output, total: input + output })
    }
    const { value: run = null } = await $.state.get(RUN)
    // Turn over with steps left: Claude waits on the person, so the clock stops.
    if (run !== null && !isPlanDone(run.steps)) await beginPause($, t)
    return next(e)
  })

  // The plan tools only. A `tool.call` hook that may match a tool turns off,
  // for that tool, the move to the background and a served call's live output,
  // so this mod never hooks the tools that stream: it reads those off the
  // model's own step instead.
  // Spelled out, one matcher per tool: a matcher the engine cannot resolve to a
  // literal name could widen to every tool, and with it the penalty above.
  //
  // The name is checked against every tool the session knows. With enough MCP
  // tools connected TypeScript gives up on that comparison (TS2589): that is
  // the checker's depth limit, not a mismatch, so it is passed over here and
  // only here.
  // @ts-ignore
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    await readPlan($, e)
    return next(e)
  }).catch(($, e, next) => next(e)) // never block a plan update

  // @ts-ignore
  on('tool.call', { tool: 'mcp__ccd_turn__update_plan' }, async ($, e, next) => {
    await readPlan($, e)
    return next(e)
  }).catch(($, e, next) => next(e))

  // What Claude is doing now: the calls the model's own step asks for, read as
  // the response settles and before the engine runs them. Nothing of the tool
  // chain is touched, so output and backgrounding are left exactly as they are.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e)
    const t0 = await $.clock.now()
    // The model was asked again, so the tools of the last step have run and
    // anything Claude was waiting on has been answered.
    await settlePause($, t0)
    await $.state.set(WAITING, null)
    const r = yield* next(e)
    const uses = r.toolUses ?? []
    if (uses.length > 0) await bumpMeter($, { tools: uses.length })
    const first = uses[0]
    if (first !== undefined) {
      const more = uses.length > 1 ? ` (+${uses.length - 1} more)` : ''
      await $.state.set(NOW, `${nowText(first.name, first.input)}${more}`)
    } else {
      await $.state.set(NOW, r.answer === '' ? null : 'Writing its answer')
    }
    $.ui.invalidate('ui.render')
    return r
  }).catch(async function* ($, e, next) {
    return yield* next(e) // a stream's handler streams too
  })

  // A verdict of `ask` means nobody but a person can settle it, so the clock
  // stops. In auto mode a classifier may settle it in a moment instead, with
  // nobody asked, so a wait counts for nothing until GRACE_MS has passed.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision === 'ask') {
      const t = await $.clock.now()
      await $.state.set(WAITING, { label: nowText(e.tool, e.input), since: t } satisfies Waiting)
      await beginPause($, t)
      $.ui.invalidate('ui.render')
    }
    return verdict
  }).catch(($, e, next) => next(e)) // never change a permission verdict

  // One band, not two. The band asks each plugin for its row in turn; `*`
  // hears them all, and the row of the readout this one replaces is answered
  // here with a row no rows tall. Hide this band (`/ember-hud`) and the old
  // row draws again: taking another plugin's row away is only ours to do
  // while ours stands in its place.
  on('ui.render', { component: 'AbovePrompt', plugin: '*' }, async ($, e, next) => {
    if (replaces === '' || e.plugin !== replaces) return next(e)
    const { value: isHidden = false } = await $.state.get(IS_HIDDEN)
    if (!takesRow({ asked: e.plugin, replaces, hasSurvey: e.props.hasSurvey, isHidden })) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box key="ember-hud-instead" height={0} />
  }).catch(($, e, next) => next(e)) // never empty the band on our account

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { value: hidden = false } = await $.state.get(IS_HIDDEN)
    if (e.props.hasSurvey || hidden) return next(e)

    const { value: run = null } = await $.state.get(RUN)
    const { value: finished = null } = await $.state.get(FINISHED)
    const { value: pause = NO_PAUSE } = await $.state.get(PAUSE)
    const { value: nowLine = null } = await $.state.get(NOW)
    const { value: waiting = null } = await $.state.get(WAITING)
    const { value: ctx = null } = await $.state.get(CTX)
    const { value: meter = NO_METER } = await $.state.get(METER)
    const { value: roll = null } = await $.state.get(ROLL)
    const { value: mins = null } = await $.state.get(MINS)
    const { value: t0 = 0 } = await $.state.get(STARTED_AT)
    const t = await $.clock.now()
    const w = e.props.bodyColumns

    const hasReading = ctx !== null && (ctx.percent !== undefined || ctx.tokens !== undefined)
    const pct =
      ctx === null || !hasReading
        ? null
        : Math.round(ctx.percent ?? (ctx.tokens !== undefined && ctx.window > 0 ? (ctx.tokens / ctx.window) * 100 : 0))

    const v = bandView({
      run,
      finished,
      pause,
      nowLine,
      waiting,
      context: pct,
      sessionStartedAt: t0,
      now: t,
      baselineMs: Number((await $.store.get(BASELINE)) ?? 0),
      isWorking: e.props.isWorking,
      etaFloorMs,
    })

    if (v === null) {
      const { Box, Text } = $.ui.resolve(e)
      const parts = idleParts({ context: pct, meter, sessionMs: t0 > 0 ? t - t0 : 0 })
      return drawIdle({ Box, Text }, parts, w, redHex(scheme))
    }

    const tone: Tone = v.mode === 'done' ? 'done' : v.mode === 'needs-you' ? 'needs' : 'working'
    const hues: Hues = { tone: toneHex(tone, scheme), red: redHex(scheme) }

    const onPress = async () => {
      if (v.action.fill !== '') {
        await $.prompt.fill({ text: v.action.fill })
        return
      }
      if (run === null) return
      const { done, current } = planCounts(run.steps)
      const lines = run.steps
        .map((s, i) => `${s.status === 'completed' ? '✓' : i === current ? '▸' : '·'} ${s.content}`)
        .join('\n')
      const head =
        waiting !== null
          ? `Waiting on you: ${waiting.label}`
          : `Step ${Math.min(run.steps.length, done + 1)} of ${run.steps.length}${nowLine !== null ? ` · ${nowLine}` : ''}`
      $.ui.toast(`${v.goal}\n${head}\n${lines}`, { timeoutMs: 12_000 })
    }

    if ((e.surface === 'desktop' || e.surface === 'vscode') && w >= DRAWN_FROM) {
      const { Box, Text, Button, Svg } = $.ui.resolve(e)
      // The wheel is as wide as the plan's longest step, so no name is cut and
      // what Claude is doing always starts at the same place beside it.
      const names = run === null ? [v.current, v.prev ?? ''] : run.steps.map((s) => s.content)
      const width = wheelWidth(names, w >= 110 ? 300 : w >= 92 ? 260 : 220)
      const turned = roll !== null && roll.to === v.index ? t - roll.at : TURN_MS
      const rolled = mins !== null && v.tiles !== null && mins.to === v.tiles.value ? t - mins.at : TURN_MS
      return drawBand(
        { Box, Text, Svg },
        v,
        w,
        hues,
        {
          ring: ringSvg({
            total: v.total,
            done: v.done,
            partial: v.partial,
            tone,
            scheme,
            context: v.context,
            isCritical: v.isCritical,
            centre: v.mode === 'done' ? 'check' : { top: String(v.stepNo), bottom: `of ${v.total}` },
          }),
          wheel: wheelSvg({
            width,
            prev: v.prev,
            current: v.current,
            next: v.next,
            tone,
            scheme,
            turn: turned < TURN_MS && roll !== null ? { sinceMs: coarse(turned), isBack: roll.to < roll.from } : null,
          }),
          wheelWidth: width,
          tiles:
            v.tiles === null
              ? null
              : tilesSvg({
                  value: v.tiles.value,
                  from: rolled < TURN_MS && mins !== null ? mins.from : null,
                  sinceMs: coarse(rolled),
                  tone,
                  scheme,
                }),
          rule: ruleSvg(scheme),
        },
        <Button key="act" label={v.action.label} variant={v.isPrimary ? 'primary' : 'secondary'} onPress={onPress} />,
      )
    }

    const { Box, Text, Button } = $.ui.resolve(e)
    const hasAction = w >= 56
    return drawRows(
      { Box, Text },
      v,
      w,
      hues,
      hasAction ? (
        <Button key="act" label={v.action.label} variant={v.isPrimary ? 'primary' : 'secondary'} onPress={onPress} />
      ) : null,
      hasAction ? Array.from(v.action.label).length + 5 : 0,
    )
  })
}
