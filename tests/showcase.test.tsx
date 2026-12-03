import { expect, test } from 'claude-code/testing'

// A reading of the band as it really draws, one line per row, so the four
// states can be compared against the artboard side by side.

const T0 = Date.UTC(2026, 11, 3, 16, 4, 0)

const band = (isWorking: boolean) =>
  ({
    plugin: 'ember-hud',
    component: 'AbovePrompt',
    requestId: 'ember-hud',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking,
      maxRows: 8,
      bodyColumns: 130,
      scroll: { offset: 0, bodyRows: 8 },
      view: {},
    },
  }) as const

const PLAN = [
  { content: 'Read the V7-Ember artboard', status: 'completed' },
  { content: 'Build the band and the state engine', status: 'completed' },
  { content: 'Wire the ETA to the task list', status: 'in_progress' },
  { content: 'Install it and retire the old HUD', status: 'pending' },
  { content: 'Show it running', status: 'pending' },
]

type Node = { type: string; props: Record<string, unknown>; children: unknown[] }

/** The strings a drawn node holds, in order. */
const words = (node: unknown): string => {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  const n = node as Node
  if (n === null || typeof n !== 'object') return ''
  return (n.children ?? []).map(words).join('')
}

/** Walk the drawn tree and read every Text and Button out in order. */
const lines = (node: unknown): string[] => {
  if (typeof node === 'string') return []
  const n = node as Node
  if (n === null || typeof n !== 'object' || typeof n.type !== 'string') return []
  if (n.type === 'Text') return [words(n)]
  if (n.type === 'Button') return [`[ ${String(n.props.label)} ]`]
  const kids = (n.children ?? []).flatMap((c) => lines(c))
  const key = String(n.props?.key ?? '')
  // The two rows of the band each print on a line of their own.
  return key === 'row1' || key === 'row2' ? [kids.join(' ')] : kids
}

const show = async (name: string, ui: { drawn: () => Promise<unknown> }) => {
  const tree = await ui.drawn()
  console.log(`\n── ${name} ${'─'.repeat(Math.max(0, 44 - name.length))}`)
  for (const l of lines(tree)) console.log(`   ${l}`)
}

/** What the model asks for in the next step the test drives. */
let pending: { name: string; input: unknown }[] = []

const step = async ($: { turn: { step: (e: unknown) => unknown } }, uses: { name: string; input: unknown }[]) => {
  pending = uses
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5', messageCount: 12 }) as AsyncIterable<unknown> & PromiseLike<unknown>
  for await (const _c of stream) void _c
}

const engine = (on: Parameters<Parameters<typeof test>[1]>[1], opts: { now: () => number; pct?: number }) => {
  const store = new Map<string, unknown>()
  on('command.register', () => ({ value: { command: 'ember-hud' } }))
  on('clock.every', () => ({ value: {} }))
  on('clock.now', () => ({ value: opts.now() }))
  on('store.get', (_, e) => ({ value: store.get(e.key) ?? null }))
  on('store.set', (_, e) => (store.set(e.key, e.value), { value: undefined }))
  on('session.usage', () => ({
    value: {
      startedAt: T0 - 16_979_000,
      context: { tokens: (opts.pct ?? 34) * 1_000, window: 100_000, percent: opts.pct ?? 34 },
      rateLimits: [],
    },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // The one model call the band makes: the task's name in a few words.
  on('model.complete', () => ({
    value: { isAnswered: true, text: 'Replace the spaceship readout HUD', usage: null },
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
  // Only the call the demo means to be asked about stops for a person.
  on('tool.check', (_, e) => ({ decision: e.tool === 'Bash' ? 'ask' : 'allow' }))
}

test('the band, read out in each of its four states', async ($, on) => {
  let now = T0
  engine(on, { now: () => now })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'Build and install a Claude mod that replaces my spaceship readout HUD' })
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: PLAN })
  now += 38_000
  await step($, [{ name: 'Edit', input: { file_path: '/x/hooks/register.tsx' } }])

  let ui = await $.ui.mount({ ...band(true), surface: 'desktop' })
  await show('Working', ui)
  await ui.unmount()

  // The same run, now waiting on a person.
  now += 4_000
  await $.tool.check({ tool: 'Bash', input: { command: 'open .', description: 'open your plugins folder' } })
  now += 180_000
  ui = await $.ui.mount({ ...band(false), surface: 'desktop' })
  await show('Needs you', ui)
  await ui.unmount()

  expect(true).toBe(true)
})

test('the band when context has run low, and when the run is done', async ($, on) => {
  let now = T0
  engine(on, { now: () => now, pct: 93 })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'Build and install a Claude mod that replaces my spaceship readout HUD' })
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: PLAN })
  now += 12_000
  await step($, [{ name: 'Bash', input: { command: 'ls', description: 'Measuring artboard heights' } }])
  let ui = await $.ui.mount({ ...band(true), surface: 'desktop' })
  await show('Working, context critical', ui)
  await ui.unmount()

  now += 388_000
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: PLAN.map((s) => ({ ...s, status: 'completed' })) })
  ui = await $.ui.mount({ ...band(false), surface: 'desktop' })
  await show('Done', ui)
  await ui.unmount()

  expect(true).toBe(true)
})

test('the band with no task running: the session instruments alone', async ($, on) => {
  let now = T0
  engine(on, { now: () => now })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await step($, [{ name: 'Read', input: { file_path: '/x/README.md' } }])
  now += 9_000
  await $.turn.complete({
    turnId: 't1',
    answer: 'Here it is.',
    reason: 'answer',
    durationMs: 9_000,
    isAborted: false,
    usage: {
      model: 'claude-opus-5',
      input_tokens: 1_100,
      cache_read_input_tokens: 48_300,
      cache_creation_input_tokens: 2_000,
      output_tokens: 1_240,
    },
  })

  const ui = await $.ui.mount({ ...band(false), surface: 'desktop' })
  await show('Idle', ui)
  await ui.unmount()

  expect(true).toBe(true)
})
