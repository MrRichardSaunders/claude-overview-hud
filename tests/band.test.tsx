import { expect, test } from 'claude-code/testing'

import { GOAL, PLAN, all, band, cellsOf, keyed, raise, said, words, world } from './world'

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
/** The drawing a keyed Box holds: its Box is its address, as a drawing has no key of its own. */
const art = (tree: unknown, key: string) => all(keyed(tree, key), 'Svg')[0]
const source = (tree: unknown, key: string): string => String(art(tree, key)?.props?.source ?? '')
const alt = (tree: unknown, key: string): string => String(art(tree, key)?.props?.alt ?? '')

test('no task: one quiet line of the session, and nothing said about status', async ($, on) => {
  world(on)
  const go = raise($)
  await go.start()
  await go.turnOver({
    model: 'claude-opus-5',
    input_tokens: 400,
    cache_read_input_tokens: 12_000,
    cache_creation_input_tokens: 0,
    output_tokens: 1_200,
  })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...band(), surface })
    const tree = await ui.drawn()
    const text = said(tree)
    expect(text).toContain('No task running')
    expect(text).toContain('context 34%')
    expect(text).toContain('last turn 12.4k in, 1.2k out')
    // The old readout's status word is gone for good.
    expect(text.toLowerCase()).not.toContain('nominal')
    expect(all(tree, 'Svg').length).toBe(0)
    await ui.unmount()
  }
})

test('the drawn band: ring, the goal over the wheel of steps, the board', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()
  await go.prompt('Can you please redesign the task band so it is more visual?')
  await w.clock.advance(300) // the summary of the request comes back
  await go.plan(PLAN)
  await w.clock.advance(38_000)
  await w.step($, [{ name: 'Edit', input: { file_path: '/x/hooks/wheel.tsx' } }])

  for (const surface of ['desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...band(), surface })
    const tree = await ui.drawn()
    // The goal is the request's summary, not its opening words.
    expect(words(keyed(tree, 'goal'))).toBe(GOAL)
    // The ring: an arc to a step, the count in its centre.
    expect(alt(tree, 'ring')).toBe('Step 3 of 5, context 34 percent')
    expect(source(tree, 'ring')).toContain('>of 5<')
    // The wheel: the step before, the step in hand, the step after.
    expect(alt(tree, 'wheel')).toBe('Done: Sketch five directions. Now: Build the task wheel. Next: Fit every row to its cells.')
    // What Claude is doing is the app's own text, beside the wheel.
    expect(words(keyed(tree, 'now'))).toMatch(/^Editing wheel\.tsx · \d+s of ~\d/)
    // The board: minutes on the tiles, and when.
    expect(alt(tree, 'leftvalue')).toMatch(/^\d+ minutes$/)
    expect(words(keyed(tree, 'left'))).toContain('left, give or take')
    expect(words(keyed(tree, 'ready'))).toMatch(/^\d\d:\d\dready by$/)
    expect(words(keyed(tree, 'meta'))).toMatch(/^context 34% · \d+h \d\dm$/)
    expect((await ui.find({ type: 'Button', key: 'act' }))?.props.label).toBe('Details')
    // The band has no frame of its own.
    expect(keyed(tree, 'ember-hud')?.props?.borderStyle).toBe(undefined)
    expect(keyed(tree, 'ember-hud')?.props?.backgroundColor).toBe(undefined)
    await ui.unmount()
  }
})

test('the goal holds still while the steps turn under it', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()
  await go.prompt('Redesign the task band')
  await w.clock.advance(300)
  await go.plan(PLAN)

  const seen: string[] = []
  for (let i = 0; i < 3; i++) {
    const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
    const tree = await ui.drawn()
    expect(words(keyed(tree, 'goal'))).toBe(GOAL)
    seen.push(alt(tree, 'wheel'))
    await ui.unmount()
    await w.clock.advance(20_000)
    await go.advance()
  }
  expect(seen[0]).toContain('Now: Build the task wheel.')
  expect(seen[1]).toContain('Now: Fit every row to its cells.')
  expect(seen[2]).toContain('Now: Run the suite on four surfaces.')
  // The same holds in a terminal: the first row is the goal, whatever the step.
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect(words(keyed(await ui.drawn(), 'goal'))).toBe(GOAL)
  await ui.unmount()
})

test('the wheel is drawn mid-turn after a step changes, then stands still', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()
  await go.plan(PLAN)
  await w.clock.advance(5_000)
  await go.advance()
  await w.clock.advance(100)

  let ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(source(await ui.drawn(), 'wheel')).toContain('@keyframes turn')
  await ui.unmount()

  await w.clock.advance(2_000)
  ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  const still = source(await ui.drawn(), 'wheel')
  expect(still).not.toContain('@keyframes')
  expect(still).toContain('Fit every row to its cells')
  await ui.unmount()
})

test('the digits roll when the minutes change, and not otherwise', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()
  await go.plan(PLAN)
  await w.clock.advance(1_000) // the clock takes its first reading of the minutes

  let ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  const before = source(await ui.drawn(), 'leftvalue')
  expect(before).not.toContain('@keyframes')
  await ui.unmount()

  // Run the step until the estimate crosses into the next minute down.
  let rolled = ''
  for (let i = 0; i < 90 && rolled === ''; i++) {
    await w.clock.advance(1_000)
    ui = await $.ui.mount({ ...band(), surface: 'desktop' })
    const now = source(await ui.drawn(), 'leftvalue')
    if (now.includes('@keyframes roll')) rolled = now
    await ui.unmount()
  }
  expect(rolled).toContain('@keyframes roll')
  await w.clock.advance(2_000)
  ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(source(await ui.drawn(), 'leftvalue')).not.toContain('@keyframes')
  await ui.unmount()
})

test('needs you: the clock stops, and the band says what it is waiting on', async ($, on) => {
  const w = world(on, { verdict: 'ask' })
  const go = raise($)
  await go.start()
  await go.todos(PLAN)
  await w.clock.advance(5_000)
  await go.check('Push the branch to origin')
  await w.clock.advance(180_000)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...band(), surface })
    const text = said(await ui.drawn())
    expect(text).toContain('Waiting on you: Push the branch to origin')
    expect(text).toContain('paused')
    expect(text).toContain('on hold')
    expect((await ui.find({ type: 'Button', key: 'act' }))?.props.label).toBe('Review')
    await ui.unmount()
  }
})

test('done: what the run took against its estimate, and the last step', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()
  await go.prompt('Redesign the task band')
  await w.clock.advance(300)
  await go.todos(PLAN)
  await w.clock.advance(400_000)
  await go.todos(PLAN.map((s) => ({ ...s, status: 'completed' })))
  await w.clock.advance(2_000)

  const ui = await $.ui.mount({ ...band(130, false), surface: 'desktop' })
  const tree = await ui.drawn()
  expect(words(keyed(tree, 'goal'))).toBe(GOAL)
  expect(alt(tree, 'wheel')).toBe('Done: Run the suite on four surfaces. Now: All five steps delivered.')
  expect(words(keyed(tree, 'now'))).toBe('nothing skipped')
  expect(words(keyed(tree, 'left'))).toMatch(/taken, .+ estimated$/)
  expect(words(keyed(tree, 'ready'))).toMatch(/^\d\d:\d\dfinished$/)
  expect((await ui.find({ type: 'Button', key: 'act' }))?.props.label).toBe('Open result')
  await ui.unmount()

  const rows = await $.ui.mount({ ...band(130, false), surface: 'terminal' })
  const text = said(await rows.drawn())
  expect(text).toContain('All five steps delivered')
  expect(text).toContain('✓ Run the suite on four surfaces')
  await rows.unmount()
})

test('context nearly full: only then does the band speak of it, and offers a hand off', async ($, on) => {
  const w = world(on, { context: 93 })
  const go = raise($)
  await go.start()
  await go.todos(PLAN)
  await w.clock.advance(12_000)
  await w.step($, [{ name: 'Bash', input: { command: 'ls', description: 'Running the width sweep' } }])

  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  const tree = await ui.drawn()
  const meta = all(keyed(tree, 'meta'), 'Text')[0]
  expect(words(meta)).toContain('context 93%, nearly full')
  expect(meta?.props?.color).toBe('#ff6b5e')
  // The alert colour is context's alone: the work is still ember.
  expect(source(tree, 'ring')).toContain('--tone:#ff9f5a')
  expect(source(tree, 'ring')).toContain('class="r"')
  expect((await ui.find({ type: 'Button', key: 'act' }))?.props.label).toBe('Hand off')
  await ui.unmount()
})

test('a terminal: three rows, the step in hand with a row to itself', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()
  await go.prompt('Redesign the task band')
  await w.clock.advance(300)
  await go.plan(PLAN)
  await w.clock.advance(38_000)
  await w.step($, [{ name: 'Edit', input: { file_path: '/x/hooks/wheel.tsx' } }])

  const ui = await $.ui.mount({ ...band(112), surface: 'terminal' })
  const tree = await ui.drawn()
  expect(all(tree, 'Svg').length).toBe(0)
  expect(words(keyed(tree, 'count'))).toMatch(/^[○◔◑◕●]3\/5$/)
  expect(words(keyed(tree, 'goal'))).toBe(GOAL)
  expect(words(keyed(tree, 'left'))).toMatch(/^│\d+ min ?left$|^│\d+sleft$/)
  expect(words(keyed(tree, 'cells'))).toBe('▰▰▰▱▱')
  expect(words(keyed(tree, 'step'))).toBe('●Build the task wheel')
  expect(words(keyed(tree, 'now'))).toMatch(/^·Editing wheel\.tsx · \d+s of ~/)
  expect(words(keyed(tree, 'next'))).toBe('○ Fit every row to its cells')
  await ui.unmount()
})

test('no row of the band can wrap, at any width, on any surface', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()
  await go.prompt('A goal with a long enough name that it has to be cut on any narrow band at all')
  // A long plan with long names: the widest the band gets.
  const long = Array.from({ length: 11 }, (_, i) => ({
    content: `Step number ${i + 1} with a long enough name to matter here`,
    status: i < 4 ? 'completed' : i === 4 ? 'in_progress' : 'pending',
  }))
  await go.todos(long)
  await w.clock.advance(20_000)
  await w.step($, [{ name: 'Bash', input: { command: 'ls', description: 'Listing every file in the folder, slowly' } }])

  for (const surface of SURFACES) {
    for (let columns = 24; columns <= 220; columns += 7) {
      const ui = await $.ui.mount({ ...band(columns), surface })
      const tree = await ui.drawn()
      // No Text is left on the default, which breaks a long line into rows.
      for (const text of all(tree, 'Text')) {
        expect(String(text.props?.wrap ?? 'wrap')).toMatch(/^truncate|^end$|^middle$/)
      }
      // Every drawing declares the room it takes, so the layout never guesses.
      for (const art of all(tree, 'Svg')) {
        expect(typeof art.props?.width).toBe('number')
        expect(typeof art.props?.height).toBe('number')
        expect(String(art.props?.alt ?? '').length > 0).toBe(true)
      }
      // In rows, what cannot give way is planned to fit: the goal and the
      // step's activity are the parts that cut, and each has room left.
      const row1 = keyed(tree, 'row1')
      if (row1 !== undefined) {
        const fixed = cellsOf(row1) - cellsOf(keyed(tree, 'goal'))
        expect(fixed).toBeLessThanOrEqual(Math.max(8, columns - 2))
        const row2 = keyed(tree, 'row2')
        expect(cellsOf(row2) - cellsOf(keyed(tree, 'now'))).toBeLessThanOrEqual(Math.max(8, columns - 2))
      }
      await ui.unmount()
    }
  }
})

test('hidden, the band draws nothing; shown again, it is back', async ($, on) => {
  world(on)
  const go = raise($)
  await go.start()
  await go.todos(PLAN)
  await go.hide()
  let ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect(keyed(await ui.drawn(), 'ember-hud')).toBe(undefined)
  await ui.unmount()
  await go.hide()
  ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect(keyed(await ui.drawn(), 'ember-hud') !== undefined).toBe(true)
  await ui.unmount()
})
