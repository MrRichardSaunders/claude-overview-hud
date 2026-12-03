// The world beneath the mod, for its tests: a clock that moves only when a
// test moves it, a store in memory, and an engine that answers the calls the
// mod makes. Nothing here is the mod's own.

import { mock, test, type Engine } from 'claude-code/testing'

/** The `on` a test is handed: the kit does not export its type by name. */
type TestBody = Extract<Parameters<typeof test>[1 | 2], (...args: never[]) => unknown>
export type On = Parameters<TestBody>[1]

export const T0 = Date.UTC(2026, 11, 3, 19, 30, 0)

export const PLAN = [
  { content: 'Read the band and its tests', status: 'completed' },
  { content: 'Sketch five directions', status: 'completed' },
  { content: 'Build the task wheel', status: 'in_progress' },
  { content: 'Fit every row to its cells', status: 'pending' },
  { content: 'Run the suite on four surfaces', status: 'pending' },
] as const

export const GOAL = 'Redesign the task band'

/** The band as the engine asks for it, at a width in cells. */
export const band = (bodyColumns = 130, isWorking = true) =>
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

type Use = { name: string; input: unknown }

export function world(on: On, opts: { context?: number; summary?: string; verdict?: 'ask' | 'allow' } = {}) {
  const clock = mock.clock(on, { now: T0 })
  mock.store(on)
  let wanted: Use[] = []

  // The kit checks what each of these answers as the engine's own; they are
  // written as plain data and passed through one cast, here.
  const answer = on as unknown as (event: string, hook: (...args: never[]) => unknown) => void
  answer('command.register', () => ({ value: { command: 'ember-hud' } }))
  answer('session.usage', () => ({
    value: {
      startedAt: T0 - 17_000_000,
      context: { tokens: (opts.context ?? 34) * 1_000, window: 100_000, percent: opts.context ?? 34 },
      rateLimits: [],
    },
  }))
  answer('session.start', (_: never, e: { cwd: string }) => ({ cwd: e.cwd }))
  answer('prompt.submit', (_: never, e: { text: string }) => ({ text: e.text }))
  answer('tool.call', () => ({ result: {} }))
  answer('tool.check', () => ({ decision: opts.verdict ?? 'allow' }))
  answer('turn.start', () => ({ turnId: 't1' }))
  answer('turn.complete', () => ({ text: '' }))
  // The one model call the mod makes: the task's goal in a few words.
  answer('model.complete', () => ({ value: { isAnswered: true, text: opts.summary ?? GOAL, usage: null } }))
  // The bottom of the chain is the model: it answers with the calls it wants.
  answer('turn.step', async function* (_: never, e: { turnId: string; index: number }) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: wanted, stopReason: 'tool_use', usage: null }
  })

  return {
    clock,
    /** One model step that asks for these tool calls. */
    async step($: Engine, uses: Use[]): Promise<void> {
      wanted = uses
      const call = $.turn.step as unknown as (e: object) => AsyncIterable<unknown>
      for await (const chunk of call({ turnId: 't1', index: 0, model: 'claude-opus-5', messageCount: 12 })) void chunk
    },
  }
}

/** The mod's calls, raised as the engine raises them, without their whole typed envelope. */
export function raise($: Engine) {
  const call = $ as unknown as Record<string, Record<string, (e: object) => Promise<unknown>>>
  return {
    start: () => call.session!.start!({ cwd: '/', surface: 'desktop', isInteractive: true }),
    prompt: (text: string) => call.prompt!.submit!({ text }),
    plan: (items: readonly { content: string; status: string }[]) =>
      call.tool!.call!({ tool: 'mcp__ccd_turn__update_plan', items }),
    todos: (todos: readonly { content: string; status: string }[]) => call.tool!.call!({ tool: 'TodoWrite', todos }),
    advance: () => call.tool!.call!({ tool: 'mcp__ccd_turn__update_plan', advance: true }),
    check: (description: string) => call.tool!.check!({ tool: 'Bash', input: { command: 'x', description } }),
    turnOver: (usage?: object) =>
      call.turn!.complete!({ turnId: 't1', answer: 'ok', reason: 'answer', durationMs: 9_000, isAborted: false, ...(usage ? { usage } : {}) }),
    hide: () => call.command!.run!({ command: 'ember-hud' }),
  }
}

// ------------------------------------------------------------ reading a tree

export type Drawn = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

const isNode = (n: unknown): n is Drawn => n !== null && typeof n === 'object' && typeof (n as Drawn).type === 'string'

/** Every node of one type under a drawn tree, in order. */
export function all(node: unknown, type: string): Drawn[] {
  if (!isNode(node)) return []
  const below = (node.children ?? []).flatMap((c) => all(c, type))
  return node.type === type ? [node, ...below] : below
}

/** The node with this key, or undefined. */
export function keyed(node: unknown, key: string): Drawn | undefined {
  if (!isNode(node)) return undefined
  if (node.props?.key === key) return node
  for (const c of node.children ?? []) {
    const hit = keyed(c, key)
    if (hit !== undefined) return hit
  }
  return undefined
}

/** The words a node holds, in order. */
export function words(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (!isNode(node)) return ''
  return (node.children ?? []).map(words).join('')
}

/** The cells a row takes as drawn: its text, and the gaps between its boxes. */
export function cellsOf(node: unknown): number {
  if (typeof node === 'string') return Array.from(node).length
  if (!isNode(node)) return 0
  if (node.type === 'Button') return Array.from(String(node.props?.label ?? '')).length + 4
  const kids = (node.children ?? []).map((c) => cellsOf(c)).filter((c) => c > 0)
  const gap = node.type === 'Box' && node.props?.flexDirection === 'row' ? Number(node.props?.gap ?? 0) : 0
  const own = kids.reduce((a, b) => a + b, 0) + gap * Math.max(0, kids.length - 1)
  return typeof node.props?.width === 'number' ? Math.max(node.props.width, own) : own
}

/** What every Text of a tree reads, joined: for asking what the band says. */
export const said = (node: unknown): string =>
  all(node, 'Text')
    .map((t) => words(t))
    .join(' | ')
