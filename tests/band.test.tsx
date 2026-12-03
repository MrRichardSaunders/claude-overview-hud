import { expect, test } from 'claude-code/testing'

const T0 = 1_764_000_000_000

const band = (bodyColumns = 130, isWorking = true) =>
  ({
    plugin: 'ember-hud',
    component: 'AbovePrompt',
    requestId: 'ember-hud',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking,
      maxRows: 8,
      bodyColumns,
      scroll: { offset: 0, bodyRows: 8 },
      view: {},
    },
  }) as const

const PLAN = [
  { content: 'Read the artboard', status: 'completed' },
  { content: 'Build the mockup', status: 'completed' },
  { content: 'Write the mod', status: 'in_progress' },
  { content: 'Install it', status: 'pending' },
  { content: 'Show it running', status: 'pending' },
]

/** Nothing sits beneath the plugin: each hook here stands for the engine. */
/** What the model asks for in the next step the test drives. */
let pending: { name: string; input: unknown }[] = []

const step = async ($: { turn: { step: (e: unknown) => unknown } }, uses: { name: string; input: unknown }[]) => {
  pending = uses
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5', messageCount: 12 }) as AsyncIterable<unknown> & PromiseLike<unknown>
  for await (const _c of stream) void _c
}

const engine = (on: Parameters<Parameters<typeof test>[1]>[1], opts: { now: () => number; pct?: number; summary?: string }) => {
  const store = new Map<string, unknown>()
  on('command.register', () => ({ value: { command: 'ember-hud' } }))
  on('clock.every', () => ({ value: {} }))
  on('store.get', (_, e) => ({ value: store.get(e.key) ?? null }))
  on('store.set', (_, e) => (store.set(e.key, e.value), { value: undefined }))
  on('clock.now', () => ({ value: opts.now() }))
  on('session.usage', () => ({
    value: {
      startedAt: T0 - 600_000,
      context: { tokens: (opts.pct ?? 34) * 1_000, window: 100_000, percent: opts.pct ?? 34 },
      rateLimits: [],
    },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // The one model call the band makes: the task's name in a few words.
  on('model.complete', () => ({
    value: { isAnswered: true, text: opts.summary ?? 'Replace the spaceship HUD band', usage: null },
  }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('tool.call', () => ({ result: {} }))
  on('turn.start', () => ({ turnId: 't1' }))
  on('turn.complete', () => ({ text: '' }))
  // The bottom of the chain is the model: it answers with the calls it wants.
  on('turn.step', async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: pending,
      stopReason: 'tool_use',
      usage: null,
    }
  })
}

test('no plan: the band thins to the session instruments, no ring and no ETA', async ($, on) => {
  engine(on, { now: () => T0 })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.complete({
    turnId: 't1',
    answer: 'Done.',
    reason: 'answer',
    durationMs: 9_000,
    isAborted: false,
    usage: {
      model: 'claude-opus-5',
      input_tokens: 400,
      cache_read_input_tokens: 12_000,
      cache_creation_input_tokens: 0,
      output_tokens: 1_200,
    },
  })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...band(), surface })
    // What the readout this band replaces used to show, in the band's chips.
    expect(await ui.find({ type: 'Text', text: /^Nominal$/ })).not.toBe(undefined)
    expect(await ui.find({ type: 'Text', text: /^Context 34%$/ })).not.toBe(undefined)
    expect((await ui.find({ type: 'Text', text: /↓/ }))?.text).toBe('12.4k↓ 1.2k↑')
    // No task, so nothing of a task: no count, no ETA, no stage line.
    expect(await ui.find({ type: 'Text', text: /\d\/\d|done ~|of ~/ })).toBe(undefined)
    expect((await ui.find({ type: 'Box', key: 'ember-hud' }))?.props.borderStyle).toBe(undefined)
    await ui.unmount()
  }
})

test('working: ember, the stage, what it is doing now and the time left', async ($, on) => {
  let now = T0
  engine(on, { now: () => now })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'Can you please build and install a Claude mod that replaces my HUD plugin?' })
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: PLAN })
  now += 38_000
  await step($, [{ name: 'Edit', input: { file_path: '/x/hooks/register.tsx' } }])

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...band(), surface })
    // Row 1: the goal of the request, not the request itself. The lead-in is
    // gone either way; the summary stands where the model answered in time.
    const name = await ui.find({ type: 'Text', text: /HUD band|Build and install/ })
    expect(name?.text).not.toContain('Can you')
    // The sub-line: stage, now, step elapsed of step estimate.
    const sub = await ui.find({ type: 'Text', text: /Write the mod/ })
    expect(sub?.text).toContain('Editing register.tsx')
    expect(sub?.text).toMatch(/\d+s of ~/)
    // The step count, and a time left with its arrival clock under it.
    expect((await ui.find({ type: 'Text', text: /^3\/5$/ }))?.text).toBe('3/5')
    expect(await ui.find({ type: 'Text', text: /^done ~\d\d:\d\d · ±\d+$/ })).not.toBe(undefined)
    // Row 2: the chips.
    expect((await ui.find({ type: 'Text', text: /^Nominal$/ }))?.props.color).toBe('#7fd99a')
    expect(await ui.find({ type: 'Text', text: /^Context 34%$/ })).not.toBe(undefined)
    expect(await ui.find({ type: 'Text', text: /^Mac linked$/ })).not.toBe(undefined)
    // Ember carries the row, and the band has no frame of its own.
    expect((await ui.find({ type: 'Text', text: /^[○◔◑◕●]$/ }))?.props.color).toBe('#ff9f5a')
    expect((await ui.find({ type: 'Box', key: 'ember-hud' }))?.props.borderStyle).toBe(undefined)
    expect((await ui.find({ type: 'Box', key: 'ember-hud' }))?.props.backgroundColor).toBe(undefined)
    await ui.unmount()
  }
})

test('needs you: amber, paused, ETA on hold, and a Review button', async ($, on) => {
  let now = T0
  engine(on, { now: () => now })
  on('tool.check', () => ({ decision: 'ask' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TodoWrite', todos: PLAN })
  now += 5_000
  await $.tool.check({ tool: 'Bash', input: { command: 'open -a Finder', description: 'Open your plugins folder' } })
  now += 180_000

  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Paused$/ }))?.props.color).toBe('#f5c451')
  expect(await ui.find({ type: 'Text', text: /^ETA on hold$/ })).not.toBe(undefined)
  const sub = await ui.find({ type: 'Text', text: /Waiting on you/ })
  expect(sub?.text).toContain('Open your plugins folder')
  expect(sub?.text).toContain('paused 3m')
  expect(await ui.find({ type: 'Button', label: 'Review' })).not.toBe(undefined)
  await ui.unmount()
})

test('done: green, what it took against the estimate, and Open result', async ($, on) => {
  let now = T0
  engine(on, { now: () => now })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'Mock up a new version of the HUD bar' })
  await $.tool.call({ tool: 'TodoWrite', todos: PLAN })
  now += 400_000
  await $.tool.call({
    tool: 'TodoWrite',
    todos: PLAN.map((s) => ({ ...s, status: 'completed' })),
  })

  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Done$/ }))?.props.color).toBe('#7fd99a')
  expect((await ui.find({ type: 'Text', text: /^✓$/ }))?.props.color).toBe('#7fd99a')
  expect((await ui.find({ type: 'Text', text: /^took .* · est / }))?.text).toMatch(/took 6m 40s · est/)
  expect((await ui.find({ type: 'Text', text: /Mock up|HUD/ }))?.text).toMatch(/Mock up a new version|HUD band/)
  expect(await ui.find({ type: 'Button', label: 'Open result' })).not.toBe(undefined)
  await ui.unmount()
})

test('critical context recolours only the two chips, and offers a hand off', async ($, on) => {
  let now = T0
  engine(on, { now: () => now, pct: 93 })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TodoWrite', todos: PLAN })
  now += 12_000
  await step($, [{ name: 'Bash', input: { command: 'ls', description: 'Measuring artboard heights' } }])

  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Critical$/ }))?.props.color).toBe('#ff6b5e')
  expect((await ui.find({ type: 'Text', text: /^Context 93%$/ }))?.props.color).toBe('#ff6b5e')
  // The row itself stays ember: only the status and context chips turn red.
  expect((await ui.find({ type: 'Text', text: /^[○◔◑◕●]$/ }))?.props.color).toBe('#ff9f5a')
  expect((await ui.find({ type: 'Text', text: /^Mac linked$/ }))?.props.color).toBe('#a8a29c')
  expect(await ui.find({ type: 'Button', label: 'Hand off' })).not.toBe(undefined)
  await ui.unmount()
})

test('the band sheds chips as it narrows, and keeps the task readable', async ($, on) => {
  engine(on, { now: () => T0 })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'TodoWrite', todos: PLAN })
  const ui = await $.ui.mount({ ...band(80), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^Nominal$/ })).not.toBe(undefined)
  expect(await ui.find({ type: 'Text', text: /^Mac linked$/ })).toBe(undefined)
  await ui.unmount()
})

// The recovery wiring itself is not testable here: a test's `$` carries each
// noun's events, and `session.messages` is a plain call with no transcript
// behind it. What it replays is covered in model.test.ts (recoverRun).

// The old readout's own row ask cannot be raised from a test: the band's asks
// carry the plugin they are made of, and a test's `$.ui.render` draws through
// the plugin under test. The rule that answers it is covered in model.test.ts
// (takesRow); the hook is its wrapper.
