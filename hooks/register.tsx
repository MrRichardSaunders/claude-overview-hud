import type { EngineInterface, Register } from 'claude-code'

import {
  CHIP_DOT,
  GREEN,
  MUTED_FG,
  NO_PAUSE,
  RED,
  SUB_FG,
  TITLE_FG,
  TRACK,
  advancePlan,
  blendEstimate,
  callInput,
  cleanTitle,
  contextLevel,
  currentOf,
  DONE_SHOWS_FOR_MS,
  GRACE_MS,
  estimate,
  fmtLeft,
  fmtRuntime,
  fmtSpan,
  fmtTimeOfDay,
  fitRow,
  fmtTok,
  goalFromPrompt,
  isPlanAdvance,
  isPlanDone,
  NO_METER,
  nowText,
  parsePlan,
  planBar,
  planCounts,
  recoverRun,
  ringGlyph,
  runElapsed,
  srcOf,
  stepElapsed,
  takesRow,
  titlePrompt,
  toneFor,
  type Finished,
  type HudMode,
  type Meter,
  type Pause,
  type Run,
  type Step,
  type Waiting,
} from './model'

// Everything the band draws from lives in $.state, so a hot reload of this
// file keeps the run, its timings and the paused clock.
const RUN = { plugin: 'ember-hud', key: 'run' } as const
const PAUSE = { plugin: 'ember-hud', key: 'pause' } as const
const NOW = { plugin: 'ember-hud', key: 'now' } as const
const WAITING = { plugin: 'ember-hud', key: 'waiting' } as const
const TITLE = { plugin: 'ember-hud', key: 'title' } as const
const METER = { plugin: 'ember-hud', key: 'meter' } as const
const CTX = { plugin: 'ember-hud', key: 'ctx' } as const
const STARTED_AT = { plugin: 'ember-hud', key: 'startedAt' } as const
const IS_HIDDEN = { plugin: 'ember-hud', key: 'isHidden' } as const
const FINISHED = { plugin: 'ember-hud', key: 'finished' } as const

/** Carried between sessions: what one stage has cost on average so far. */
const BASELINE = 'baselineStepMs'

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
 * Row 1 carries the goal, so the request is condensed by one small model call:
 * out of band, cheap, capped and time-boxed, and the first reading stands
 * wherever it does not answer in a title's shape.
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
 * Fold a new task list into the run: start it, move the stage on (recording
 * what the finished stage really cost), or close it out.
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
    return
  }

  const wasDone = planCounts(prev.steps).done
  const isDone = planCounts(next).done
  const moved = isDone > wasDone || currentOf(prev.steps) !== currentOf(next)
  const durations = [...prev.durations]

  if (isDone > wasDone) {
    // A stage closed: what it really cost, waiting time taken out.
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
    } satisfies Finished)
    await $.state.set(RUN, null)
    await $.state.set(PAUSE, NO_PAUSE)
    return
  }

  await $.state.set(RUN, run)
  if (moved) await $.state.set(PAUSE, { stepMs: 0, planMs: pause.planMs, since: null })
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

/** Fold one plan tool's call into the run and say what it was. */
async function readPlan($: EngineInterface, e: { tool: string }): Promise<void> {
  const t = await $.clock.now()
  const input = callInput(e as unknown as Record<string, unknown>)
  await applyPlan($, parsePlan(e.tool, input), isPlanAdvance(e.tool, input) ? input : null, t)
  await $.state.set(NOW, 'Updating the plan')
  $.ui.invalidate('ui.render')
}

export const register: Register = (on, options) => {
  const etaFloorMs = Math.max(0, Number(options.etaFloorSeconds ?? 0) * 1000)
  const replaces = String(options.replacesBand ?? '').trim()
  const machineChip = String(options.machineChip ?? '').trim()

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
    // whose one live reading is the session's own runtime.
    let tick = 0
    $.clock.every(1000, async () => {
      tick++
      const { value: hidden = false } = await $.state.get(IS_HIDDEN)
      if (hidden) return
      const { value: run = null } = await $.state.get(RUN)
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
    // Turn over with stages left: Claude waits on the person, so the clock stops.
    if (run !== null && !isPlanDone(run.steps)) await beginPause($, t)
    return next(e)
  })

  // The plan tools only. A `tool.call` hook that may match a tool turns off,
  // for that tool, the move to the background and a served call's live output,
  // so this mod never hooks the tools that stream: it reads those off the
  // model's own step instead.
  // Spelled out, one matcher per tool: a matcher the engine cannot resolve to a
  // literal name could widen to every tool, and with it the penalty above.
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    await readPlan($, e)
    return next(e)
  }).catch(($, e, next) => next(e)) // never block a plan update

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

    const { Box, Text, Button } = $.ui.resolve(e)
    const { value: run = null } = await $.state.get(RUN)
    const { value: finished = null } = await $.state.get(FINISHED)
    const { value: pause = NO_PAUSE } = await $.state.get(PAUSE)
    const { value: nowLine = null } = await $.state.get(NOW)
    const { value: waiting = null } = await $.state.get(WAITING)
    const { value: ctx = null } = await $.state.get(CTX)
    const { value: meter = NO_METER } = await $.state.get(METER)
    const { value: t0 = 0 } = await $.state.get(STARTED_AT)
    const t = await $.clock.now()
    const w = e.props.bodyColumns

    const pct =
      ctx === null
        ? 0
        : Math.round(
            ctx.percent ?? (ctx.tokens !== undefined && ctx.window > 0 ? (ctx.tokens / ctx.window) * 100 : 0),
          )
    const isCritical = contextLevel(pct) === 'critical'

    type Chip = { text: string; tone: string | null }
    // Nothing in the band wraps. Each row is planned against the cells it has
    // (fitRow), and as a second line of defence no Box here may shrink into a
    // break and every Text cuts rather than breaks.
    const drawChips = (chips: readonly Chip[]) => (
      <Box key="chips" flexDirection="row" gap={2} flexWrap="nowrap" flexShrink={1} minWidth={0} overflow="hidden">
        {chips.map((c, i) => (
          <Box key={`c${i}`} flexDirection="row" gap={1} flexWrap="nowrap" flexShrink={0}>
            <Text color={c.tone ?? CHIP_DOT} wrap="truncate-end">
              •
            </Text>
            <Text color={c.tone ?? MUTED_FG} wrap="truncate-end">
              {c.text}
            </Text>
          </Box>
        ))}
      </Box>
    )
    /** The cells a row has inside the band's own padding. */
    const inner = Math.max(8, w - 2)
    const statusChips: Chip[] = [
      { text: isCritical ? 'Critical' : 'Nominal', tone: isCritical ? RED : GREEN },
      { text: `Context ${ctx === null ? '--' : pct}%`, tone: isCritical ? RED : null },
    ]
    /**
     * The turn's tokens and the calls it asked for, and never as a row of
     * zeroes before there is anything to read.
     */
    const meterChips = (): Chip[] => {
      const out: Chip[] = []
      if (meter.lastIn + meter.lastOut > 0) {
        out.push({ text: `${fmtTok(meter.lastIn)}↓ ${fmtTok(meter.lastOut)}↑`, tone: null })
      }
      if (meter.tools > 0) out.push({ text: `${meter.tools} call${meter.tools === 1 ? '' : 's'}`, tone: null })
      return out
    }
    const runtimeChip: Chip = { text: fmtRuntime(t0 > 0 ? t - t0 : 0), tone: null }

    // Nothing running: the band thins to its instruments, carrying what the
    // readout it replaces used to show. No ring, no title, no ETA.
    if (run === null && (finished === null || t - finished.at > DONE_SHOWS_FOR_MS)) {
      // In order of what matters: the row keeps as many as it has cells for.
      const idle: Chip[] = [...statusChips, ...meterChips(), runtimeChip]
      if (meter.total > 0) idle.push({ text: `${fmtTok(meter.total)} session`, tone: null })
      const kept = fitRow({ columns: inner, chips: idle.map((c) => c.text), minBar: 0, lead: 3 }).chips
      return (
        <Box key="ember-hud" flexDirection="column" paddingX={1}>
          <Box key="row1" flexDirection="row" gap={2} alignItems="center" flexWrap="nowrap" overflow="hidden">
            <Box key="ring" flexShrink={0}>
              <Text color={MUTED_FG} mono wrap="truncate-end">
                ○
              </Text>
            </Box>
            {drawChips(idle.slice(0, kept))}
          </Box>
        </Box>
      )
    }

    const held = waiting === null ? 0 : t - waiting.since
    // Auto mode answers its own asks in well under the grace, so a fresh ask
    // is not a person waiting yet.
    const isAsking = waiting !== null && held >= GRACE_MS
    const mode: HudMode =
      run === null ? 'done' : isAsking || !e.props.isWorking ? 'needs-you' : 'working'
    const tone = toneFor(mode)

    let count = '✓'
    let title = finished?.title ?? 'Task'
    let sub =
      finished !== null
        ? `Delivered: ${finished.stages} stage${finished.stages === 1 ? '' : 's'} · nothing skipped`
        : 'Done'
    let big = 'Done'
    let small =
      finished !== null ? `took ${fmtSpan(finished.actualMs)} · est ${fmtSpan(finished.estMs)}` : ''
    let frac = 1
    let segArgs = { total: 1, done: 1, partial: 0 }
    let fill = { label: 'Open result', text: 'Show me the result of that task and what changed.' }

    if (run !== null) {
      const { total, done, current } = planCounts(run.steps)
      const stage = run.steps[current]?.content ?? run.steps[done]?.content ?? '-'
      const elapsed = stepElapsed(run, pause, t)
      const eta = estimate({
        steps: run.steps,
        durations: run.durations,
        baselineMs: Number((await $.store.get(BASELINE)) ?? 0),
        stepElapsedMs: elapsed,
        nowMs: t,
      })
      const partial = Math.min(0.95, elapsed / Math.max(1, eta.stepEstMs))
      count = `${Math.min(total, done + 1)}/${total}`
      title = run.title ?? stage
      frac = total === 0 ? 0 : (done + partial) / total
      segArgs = { total, done, partial }

      if (mode === 'needs-you') {
        const heldFor = isAsking ? held : pause.since === null ? 0 : t - pause.since
        sub =
          isAsking
            ? `Waiting on you: ${waiting?.label ?? 'an answer'} · paused ${fmtSpan(heldFor)}`
            : `${stage} · waiting on you · paused ${fmtSpan(heldFor)}`
        big = 'Paused'
        small = 'ETA on hold'
        fill = { label: 'Review', text: '' }
      } else {
        sub = `${stage} · ${nowLine ?? 'Thinking'} · ${fmtSpan(elapsed)} of ~${fmtSpan(eta.stepEstMs)}`
        const showEta = eta.leftMs >= etaFloorMs
        big = showEta ? fmtLeft(eta.leftMs) : '--'
        small = showEta ? `done ~${fmtTimeOfDay(eta.doneAtMs)} · ±${eta.plusMinusMin}` : 'no estimate yet'
        fill = { label: 'Details', text: '' }
      }
      if (isCritical) {
        fill = {
          label: 'Hand off',
          text: 'Hand this off: say what is done and what is left, then carry the rest on in a fresh session.',
        }
      }
    }

    // Row two, planned to the cell: the chips in order of what matters, shed
    // from the right until the bar has its room, and the bar drawn in exactly
    // what is left. The sum never passes the row, so the row never wraps.
    const wanted: Chip[] = [...statusChips]
    if (machineChip !== '') wanted.push({ text: machineChip, tone: null })
    wanted.push(runtimeChip, ...meterChips())
    // The bar is the row's subject, so it is promised its share first (about
    // two fifths of the row) and the chips take what that leaves.
    const maxBar = 44 + Math.max(0, segArgs.total - 1) + 2
    const fit = fitRow({
      columns: inner,
      chips: wanted.map((c) => c.text),
      minBar: Math.min(inner, Math.max(16, Math.min(maxBar, Math.round(inner * 0.42)))),
      maxBar,
    })
    const chips = wanted.slice(0, fit.chips)
    const bar = planBar({ ...segArgs, cells: fit.bar })

    const onPress = async () => {
      if (fill.text !== '') {
        await $.prompt.fill({ text: fill.text })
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
          : `Stage ${Math.min(run.steps.length, done + 1)} of ${run.steps.length}${nowLine !== null ? ` · ${nowLine}` : ''}`
      $.ui.toast(`${head}\n${lines}`, { timeoutMs: 12_000 })
    }

    return (
      <Box key="ember-hud" flexDirection="column" paddingX={1}>
        <Box key="row1" flexDirection="row" gap={2} alignItems="center" flexWrap="nowrap" overflow="hidden">
          <Box key="ring" flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap" flexShrink={0}>
            <Text color={tone} bold mono wrap="truncate-end">
              {ringGlyph(frac)}
            </Text>
            <Text color={tone} bold tabular wrap="truncate-end">
              {count}
            </Text>
          </Box>
          <Box key="what" flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden">
            <Text color={TITLE_FG} weight="semibold" wrap="truncate-end">
              {title}
            </Text>
            <Text color={SUB_FG} size="footnote" wrap="truncate-end">
              {sub}
            </Text>
          </Box>
          {inner >= 44 && (
            <Box key="when" flexDirection="column" alignItems="flex-end" flexShrink={0}>
              <Text color={tone} weight="bold" size="heading" tabular wrap="truncate-end">
                {big}
              </Text>
              {small !== '' && inner >= 64 && (
                <Text color={SUB_FG} size="footnote" tabular wrap="truncate-end">
                  {small}
                </Text>
              )}
            </Box>
          )}
          {inner >= 56 && (
            <Box key="actbox" flexShrink={0}>
              <Button
                key="act"
                label={fill.label}
                variant={mode === 'needs-you' && !isCritical ? 'primary' : 'secondary'}
                onPress={onPress}
              />
            </Box>
          )}
        </Box>
        <Box key="row2" flexDirection="row" gap={2} alignItems="center" flexWrap="nowrap" overflow="hidden">
          <Box key="bar" flexDirection="row" flexWrap="nowrap" flexShrink={0}>
            {bar.segs.map((s, i) => (
              <Box key={`s${i}`} flexDirection="row" flexWrap="nowrap" flexShrink={0}>
                {s.full !== '' && (
                  <Text color={tone} mono wrap="truncate-end">
                    {s.full}
                  </Text>
                )}
                {s.rest !== '' && (
                  <Text color={TRACK} mono wrap="truncate-end">
                    {s.rest}
                  </Text>
                )}
                {bar.isSeparated && i < bar.segs.length - 1 && (
                  <Text mono wrap="truncate-end">
                    {' '}
                  </Text>
                )}
              </Box>
            ))}
            <Text color={tone} mono wrap="truncate-end">
              {' •'}
            </Text>
          </Box>
          {chips.length > 0 && drawChips(chips)}
        </Box>
      </Box>
    )
  })
}
