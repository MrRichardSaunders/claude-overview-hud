import { expect, test } from 'claude-code/testing'

import {
  DEFAULT_STEP_MS,
  advancePlan,
  bandView,
  blendEstimate,
  contextLevel,
  estimate,
  fmtLeft,
  fmtSpan,
  isPlanAdvance,
  isPlanDone,
  nowText,
  parsePlan,
  planCounts,
  recoverRun,
  ringGlyph,
  cleanTitle,
  clipCells,
  delivered,
  fitParts,
  fmtSession,
  idleParts,
  stepCells,
  fmtTok,
  goalFromPrompt,
  srcOf,
  stepElapsed,
  takesRow,
  titlePrompt,
  type BandInput,
  type Step,
} from '../hooks/model'

const steps = (...spec: [string, Step['status']][]): Step[] =>
  spec.map(([content, status]) => ({ content, status }))

test('the task list is read from either plan tool', () => {
  expect(parsePlan('TodoWrite', { todos: [{ content: 'Build it', status: 'in_progress', activeForm: 'Building' }] }))
    .toEqual([{ content: 'Build it', status: 'in_progress' }])
  expect(
    parsePlan('mcp__ccd_turn__update_plan', {
      items: [
        { content: 'Read the spec', status: 'completed' },
        { content: 'Write the mod', status: 'in_progress' },
      ],
      scope: 'first_task',
    }),
  ).toEqual([
    { content: 'Read the spec', status: 'completed' },
    { content: 'Write the mod', status: 'in_progress' },
  ])
  expect(parsePlan('Bash', { command: 'ls' })).toBe(null)
})

test('a cursor move with no list moves the stage on', () => {
  expect(isPlanAdvance('mcp__ccd_turn__update_plan', { advance: true })).toBe(true)
  expect(isPlanAdvance('mcp__ccd_turn__update_plan', { items: [] })).toBe(false)
  const moved = advancePlan(steps(['a', 'completed'], ['b', 'in_progress'], ['c', 'pending']), { advance: true })
  expect(moved.map((s) => s.status)).toEqual(['completed', 'completed', 'in_progress'])
  const jumped = advancePlan(steps(['a', 'in_progress'], ['b', 'pending'], ['c', 'pending']), { done: [1], start: 3 })
  expect(jumped.map((s) => s.status)).toEqual(['completed', 'pending', 'in_progress'])
})

test('counts and completion', () => {
  const plan = steps(['a', 'completed'], ['b', 'completed'], ['c', 'in_progress'], ['d', 'pending'], ['e', 'pending'])
  expect(planCounts(plan)).toEqual({ total: 5, done: 2, current: 2 })
  expect(isPlanDone(plan)).toBe(false)
  expect(isPlanDone(steps(['a', 'completed']))).toBe(true)
  expect(isPlanDone([])).toBe(false)
})

test('what it is doing now, in plain language', () => {
  expect(nowText('Bash', { command: 'npm test', description: 'Run the test suite' })).toBe('Run the test suite')
  expect(nowText('Read', { file_path: '/a/b/register.tsx' })).toBe('Reading register.tsx')
  expect(nowText('Edit', { file_path: 'hooks/model.ts' })).toBe('Editing model.ts')
  expect(nowText('Grep', { pattern: 'AbovePrompt' })).toBe('Searching for AbovePrompt')
  expect(nowText('WebFetch', { url: 'https://example.com/a' })).toBe('Reading example.com')
  expect(nowText('mcp__linear_server__issue_search', { q: 'x' })).toContain('issue search')
})

test('the estimate blends the baseline with this run"s own pace', () => {
  expect(blendEstimate(0, [])).toBe(DEFAULT_STEP_MS)
  expect(blendEstimate(100_000, [])).toBe(100_000)
  // One fast step pulls the estimate down, but not all the way.
  const blended = blendEstimate(100_000, [20_000])
  expect(blended < 100_000).toBe(true)
  expect(blended > 20_000).toBe(true)
})

test('time left covers the current step and the ones after it', () => {
  const plan = steps(['a', 'completed'], ['b', 'in_progress'], ['c', 'pending'], ['d', 'pending'])
  const eta = estimate({
    steps: plan,
    durations: [60_000],
    baselineMs: 60_000,
    stepElapsedMs: 20_000,
    nowMs: 1_000_000,
  })
  // 40s left of this step, plus two whole steps at ~60s.
  expect(eta.stepEstMs).toBe(60_000)
  expect(eta.leftMs).toBe(160_000)
  expect(eta.doneAtMs).toBe(1_160_000)
  expect(eta.plusMinusMin >= 1).toBe(true)
  // A step past its estimate still has something left on it.
  const over = estimate({ steps: plan, durations: [60_000], baselineMs: 60_000, stepElapsedMs: 300_000, nowMs: 0 })
  expect(over.leftMs > 120_000).toBe(true)
})

test('the clock does not count time spent waiting on a person', () => {
  const run = { startedAt: 0, stepStartedAt: 1_000 }
  expect(stepElapsed(run, { stepMs: 0, planMs: 0, since: null }, 11_000)).toBe(10_000)
  // 4s of it was a settled wait, and 2s more is still waiting.
  expect(stepElapsed(run, { stepMs: 4_000, planMs: 4_000, since: 9_000 }, 11_000)).toBe(4_000)
})

test('formatting', () => {
  expect(fmtLeft(45_000)).toBe('45s')
  expect(fmtLeft(180_000)).toBe('3 min')
  expect(fmtLeft(4_800_000)).toBe('1h 20m')
  expect(fmtSpan(38_000)).toBe('38s')
  expect(fmtSpan(90_000)).toBe('1m 30s')
  expect(fmtSession(16_979_000)).toBe('4h 42m')
  expect(fmtSession(43 * 60_000)).toBe('43m')
  expect(fmtSession(3_780_000)).toBe('1h 03m')
})

test('context only becomes news when it is nearly full', () => {
  expect(contextLevel(89)).toBe('fine')
  expect(contextLevel(90)).toBe('critical')
})

test('the ring and the cells a terminal draws the plan with', () => {
  expect(ringGlyph(0)).toBe('○')
  expect(ringGlyph(1)).toBe('●')
  expect(ringGlyph(0.5)).toBe('◑')
  // One cell to a step: two done, one in hand, two to come.
  expect(stepCells({ total: 5, done: 2, hasCurrent: true })).toEqual({ lit: '▰▰', live: '▰', dark: '▱▱' })
  expect(stepCells({ total: 5, done: 5, hasCurrent: false })).toEqual({ lit: '▰▰▰▰▰', live: '', dark: '' })
  // More steps than cells: the same run, filled by the fraction done.
  const many = stepCells({ total: 40, done: 20, hasCurrent: true, most: 10 })
  expect(many.lit + many.live + many.dark).toBe('▰▰▰▰▰▰▱▱▱▱')
  expect(clipCells('Build the task wheel', 12)).toBe('Build the t…')
  expect(clipCells('Short', 12)).toBe('Short')
})

test('a plan already in flight is replayed from the session"s own rows', () => {
  const rows = [
    { role: 'user' as const, text: 'Rebuild the HUD plugin\n\nFollow the artboard.', toolUses: [] },
    {
      role: 'assistant' as const,
      text: '',
      toolUses: [
        {
          tool: 'mcp__ccd_turn__update_plan',
          input: {
            items: [
              { content: 'Read the artboard', status: 'in_progress' },
              { content: 'Build the band', status: 'pending' },
              { content: 'Install it', status: 'pending' },
            ],
          },
        },
      ],
    },
    { role: 'user' as const, text: 'carry on', toolUses: [] },
    { role: 'assistant' as const, text: '', toolUses: [{ tool: 'mcp__ccd_turn__update_plan', input: { advance: true } }] },
  ]
  const found = recoverRun(rows)
  expect(found?.steps.map((s) => s.status)).toEqual(['completed', 'in_progress', 'pending'])
  // The name is the request that was in force when the plan was written.
  expect(found?.title).toBe('Rebuild the HUD plugin')
})

test('nothing is recovered from a session with no plan, or one already finished', () => {
  expect(recoverRun([{ role: 'user', text: 'hello', toolUses: [] }])).toBe(null)
  expect(
    recoverRun([
      {
        role: 'assistant',
        text: '',
        toolUses: [{ tool: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }] } }],
      },
    ]),
  ).toBe(null)
})

test('the title is the goal of the request, not its opening words', () => {
  // The lead-in goes, and the ask is what is left.
  expect(goalFromPrompt('Can you please build and install a Claude mod for me?')).toBe(
    'Build and install a Claude mod',
  )
  // Longer than a name: cut at a word, with the cut shown.
  expect(goalFromPrompt('Rework the whole band so every stage carries its own estimate')).toBe(
    'Rework the whole band so every stage carries…',
  )
  expect(goalFromPrompt('Hey, fix the ETA drift')).toBe('Fix the ETA drift')
  // A reaction is not a goal: the ask behind it is.
  expect(goalFromPrompt('I like the new one, but I need some updates.\nThe title has to be a summary.')).toBe(
    'The title has to be a summary',
  )
  // A request that only reacts still gets a name rather than nothing.
  expect(goalFromPrompt('That is perfect, thanks')).toBe('That is perfect, thanks')
  // Pasted wrappers, fences and links say nothing and are dropped.
  expect(goalFromPrompt('<pasted id="7">Ship the release notes page</pasted>')).toBe(
    'Ship the release notes page',
  )
  expect(goalFromPrompt('   ')).toBe(null)
  // One request, one name: a late summary cannot land on a newer request.
  expect(srcOf('  Build   the thing\n')).toBe('Build the thing')
  expect(titlePrompt('x'.repeat(2_000)).length).toBe(1_201)
})

test("a model's answer is held to the shape of a title", () => {
  expect(cleanTitle('"Replace the spaceship HUD band"')).toBe('Replace the spaceship HUD band')
  expect(cleanTitle('  rebuild the task band.\n')).toBe('Rebuild the task band')
  // Not a title: a sentence about itself, or an answer too long to be a name.
  expect(cleanTitle('I would name this task "something"')).toBe(null)
  expect(cleanTitle('A title that runs on with far too many words in it to be a name at all')).toBe(null)
  expect(cleanTitle('   ')).toBe(null)
})

test('the instruments: token readings, and whose row this band takes', () => {
  expect(fmtTok(0)).toBe('0')
  expect(fmtTok(940)).toBe('940')
  expect(fmtTok(12_400)).toBe('12.4k')
  expect(fmtTok(125_000)).toBe('125k')
  expect(fmtTok(1_240_000)).toBe('1.2M')
  const asks = { replaces: 'flight-deck', hasSurvey: false, isHidden: false }
  expect(takesRow({ ...asks, asked: 'flight-deck' })).toBe(true)
  // Another plugin's row is its own, and so is its own row while this is hidden.
  expect(takesRow({ ...asks, asked: 'some-other-band' })).toBe(false)
  expect(takesRow({ ...asks, asked: 'flight-deck', isHidden: true })).toBe(false)
  expect(takesRow({ ...asks, asked: 'flight-deck', hasSurvey: true })).toBe(false)
  expect(takesRow({ ...asks, asked: undefined })).toBe(false)
  expect(takesRow({ ...asks, replaces: '', asked: 'flight-deck' })).toBe(false)
})

// ----------------------------------------------------------- the band as data

const HOUR = 3_600_000
const BASE = 20 * HOUR
const at = (extra: Partial<BandInput>): BandInput => ({
  run: {
    steps: steps(
      ['Read the band', 'completed'],
      ['Sketch five directions', 'completed'],
      ['Build the task wheel', 'in_progress'],
      ['Fit every row', 'pending'],
    ),
    title: 'Redesign the task band',
    startedAt: BASE,
    stepStartedAt: BASE + 100_000,
    durations: [60_000, 80_000],
    estAtStart: 360_000,
  },
  finished: null,
  pause: { stepMs: 0, planMs: 0, since: null },
  nowLine: 'Editing wheel.tsx',
  waiting: null,
  context: 34,
  sessionStartedAt: BASE + 130_000 - 5 * HOUR,
  now: BASE + 130_000,
  baselineMs: 90_000,
  isWorking: true,
  etaFloorMs: 0,
  ...extra,
})

test('the band as data: a goal that holds, and the steps either side of the one in hand', () => {
  const v = bandView(at({}))
  expect(v?.mode).toBe('working')
  expect(v?.goal).toBe('Redesign the task band')
  expect([v?.prev, v?.current, v?.next]).toEqual(['Sketch five directions', 'Build the task wheel', 'Fit every row'])
  expect([v?.stepNo, v?.total, v?.done, v?.index]).toEqual([3, 4, 2, 2])
  expect(v?.nowLine).toMatch(/^Editing wheel\.tsx · 30s of ~1m \d+s$/)
  expect(v?.tiles?.unit).toBe('min')
  expect(v?.tiles?.label).toMatch(/^left, give or take \d+$/)
  expect(v?.readyLabel).toBe('ready by')
  expect(v?.contextText).toBe('context 34%')
  expect(v?.sessionText).toBe('5h 00m')
  expect(v?.action.label).toBe('Details')

  // The goal is the same on every step: only what is under it changes.
  const later = bandView(
    at({
      run: {
        ...at({}).run!,
        steps: steps(['Read the band', 'completed'], ['Sketch five directions', 'completed'], ['Build the task wheel', 'completed'], ['Fit every row', 'in_progress']),
      },
    }),
  )
  expect(later?.goal).toBe(v?.goal)
  expect([later?.prev, later?.current, later?.next]).toEqual(['Build the task wheel', 'Fit every row', null])
})

test('the band as data: waiting, done, nearly full and idle', () => {
  // A turn that ended with steps left is Claude waiting: the ETA goes on hold.
  const waiting = bandView(at({ isWorking: false, pause: { stepMs: 0, planMs: 0, since: BASE + 120_000 } }))
  expect(waiting?.mode).toBe('needs-you')
  expect(waiting?.nowLine).toBe('Waiting on you')
  expect(waiting?.ready).toBe('on hold')
  expect(waiting?.tiles?.label).toBe('paused 10s ago')
  expect([waiting?.action.label, waiting?.isPrimary]).toEqual(['Review', true])

  // A permission ask names what it is waiting on, once the grace has passed.
  const asking = at({ waiting: { label: 'Push the branch', since: BASE + 125_000 } })
  expect(bandView({ ...asking, now: asking.now - 4_000 })?.mode).toBe('working')
  expect(bandView(asking)?.nowLine).toBe('Waiting on you: Push the branch')

  const done = bandView(
    at({ run: null, finished: { at: BASE, actualMs: 776_000, estMs: 750_000, title: 'Redesign the task band', stages: 6, last: 'Publish the mod' }, now: BASE + 10_000 }),
  )
  expect(done?.mode).toBe('done')
  expect(done?.goal).toBe('Redesign the task band')
  expect([done?.prev, done?.current, done?.next]).toEqual(['Publish the mod', 'All six steps delivered', null])
  expect(done?.tiles).toEqual({ value: 13, unit: 'min', label: 'taken, 12m 30s estimated', lead: 'took', rest: '12m 56s' })
  expect(done?.readyLabel).toBe('finished')
  expect(done?.action.label).toBe('Open result')
  expect(delivered(1)).toBe('The step is delivered')
  expect(delivered(20)).toBe('All 20 steps delivered')

  // Past ten minutes the finished reading has been read, and the band is idle.
  expect(bandView(at({ run: null, finished: { at: BASE, actualMs: 1, estMs: 1, title: null, stages: 2 }, now: BASE + 11 * 60_000 }))).toBe(null)
  expect(bandView(at({ run: null }))).toBe(null)

  // Nearly full is the only time context is more than a quiet reading.
  const full = bandView(at({ context: 93 }))
  expect([full?.isCritical, full?.contextText, full?.action.label]).toEqual([true, 'context 93%, nearly full', 'Hand off'])
  expect(bandView(at({ context: null }))?.contextText).toBe(null)

  // A long run reads in hours, since the tiles hold two digits.
  const long = bandView(at({ baselineMs: 90 * 60_000, run: { ...at({}).run!, durations: [] } }))
  expect(long?.tiles?.unit).toBe('hr')
})

test('what gives way first when the band narrows', () => {
  const parts = [
    { text: 'context 34%', rank: 0 },
    { text: 'last turn 51.4k in, 1.2k out', rank: 3 },
    { text: '12 calls', rank: 2 },
    { text: '4h 43m', rank: 1 },
  ]
  expect(fitParts(parts, 200).map((p) => p.text)).toEqual(parts.map((p) => p.text))
  // The least needed goes first, and what is left keeps its order.
  expect(fitParts(parts, 40).map((p) => p.text)).toEqual(['context 34%', '12 calls', '4h 43m'])
  expect(fitParts(parts, 22).map((p) => p.text)).toEqual(['context 34%', '4h 43m'])
  expect(fitParts(parts, 4)).toEqual([])
  for (let cells = 0; cells <= 120; cells++) {
    const kept = fitParts(parts, cells)
    const used = kept.reduce((n, p) => n + p.text.length, 0) + 3 * Math.max(0, kept.length - 1)
    expect(used).toBeLessThanOrEqual(cells)
  }

  const idle = idleParts({ context: 93, meter: { lastIn: 51_400, lastOut: 1_200, total: 52_600, tools: 12 }, sessionMs: 17_000_000 })
  expect(idle.map((p) => p.text)).toEqual(['context 93%, nearly full', 'last turn 51.4k in, 1.2k out', '12 calls', '4h 43m'])
  expect(idle[0]?.isAlert).toBe(true)
  // Before anything has happened there is nothing to report but the session's age.
  expect(idleParts({ context: null, meter: { lastIn: 0, lastOut: 0, total: 0, tools: 0 }, sessionMs: 60_000 }).map((p) => p.text)).toEqual(['1m'])
})
