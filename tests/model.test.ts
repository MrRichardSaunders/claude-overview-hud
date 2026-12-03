import { expect, test } from 'claude-code/testing'

import {
  DEFAULT_STEP_MS,
  advancePlan,
  barCells,
  blendEstimate,
  chipsCells,
  contextLevel,
  estimate,
  fitRow,
  fmtLeft,
  fmtRuntime,
  fmtSpan,
  isPlanAdvance,
  isPlanDone,
  nowText,
  parsePlan,
  planBar,
  planCounts,
  recoverRun,
  ringGlyph,
  segments,
  cleanTitle,
  fmtTok,
  goalFromPrompt,
  srcOf,
  stepElapsed,
  takesRow,
  titlePrompt,
  toneFor,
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
  expect(fmtRuntime(16_979_000)).toBe('282:59')
})

test('states and the critical-context rule', () => {
  expect(toneFor('working')).toBe('#ff9f5a')
  expect(toneFor('needs-you')).toBe('#f5c451')
  expect(toneFor('done')).toBe('#7fd99a')
  expect(contextLevel(89)).toBe('nominal')
  expect(contextLevel(90)).toBe('critical')
})

test('the ring fills and the bar keeps one segment per stage', () => {
  expect(ringGlyph(0)).toBe('○')
  expect(ringGlyph(1)).toBe('●')
  expect(ringGlyph(0.5)).toBe('◑')
  const segs = segments({ total: 5, done: 2, partial: 0.5, cells: 20 })
  expect(segs.length).toBe(5)
  expect(segs[0]?.rest).toBe('')
  expect(segs[2]?.full.length).toBe(2)
  expect(segs[2]?.rest.length).toBe(2)
  expect(segs[4]?.full).toBe('')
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

test('a planned row never takes more cells than it has', () => {
  // The bar: one run per stage while there is room to part them, then one
  // unbroken run, and in neither case a cell past its budget.
  for (let total = 1; total <= 40; total++) {
    for (let cells = 3; cells <= 90; cells++) {
      for (const done of [0, Math.floor(total / 2), total]) {
        const plan = planBar({ total, done, partial: 0.4, cells })
        expect(barCells(plan)).toBeLessThanOrEqual(cells)
        if (plan.isSeparated) expect(plan.segs.length).toBe(total)
      }
    }
  }
  const five = planBar({ total: 5, done: 2, partial: 0.5, cells: 26 })
  expect(five.isSeparated).toBe(true)
  expect(five.segs.map((s) => s.full.length + s.rest.length)).toEqual([4, 4, 4, 4, 4])
  expect(five.segs[2]?.full.length).toBe(2)
  // Thirty stages in twenty cells cannot be parted: one run, filled by the fraction.
  const many = planBar({ total: 30, done: 15, partial: 0, cells: 20 })
  expect(many.isSeparated).toBe(false)
  expect(many.segs[0]?.full.length).toBe(9)

  // The chips: shed from the right until the bar has its share.
  const chips = ['Nominal', 'Context 34%', 'Mac linked', '283:37', '51.4k↓ 1.2k↑', '12 calls']
  expect(chipsCells(['Nominal', 'Context 34%'])).toBe(9 + 13 + 2)
  for (let columns = 6; columns <= 240; columns++) {
    const fit = fitRow({ columns, chips, minBar: Math.min(columns, 16), maxBar: 50 })
    const used = fit.bar + (fit.chips > 0 ? 2 + chipsCells(chips.slice(0, fit.chips)) : 0)
    expect(used).toBeLessThanOrEqual(columns)
    expect(fit.bar).toBeGreaterThanOrEqual(0)
  }
  expect(fitRow({ columns: 200, chips, minBar: 16, maxBar: 50 })).toEqual({ bar: 50, chips: 6 })
  expect(fitRow({ columns: 44, chips, minBar: 16, maxBar: 50 }).chips).toBe(2)
  // A row of chips alone, behind a leading glyph.
  expect(fitRow({ columns: 30, chips, minBar: 0, lead: 3 }).chips).toBe(2)
})
