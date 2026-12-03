import { expect, test } from 'claude-code/testing'

import { PLAN, all, band, keyed, raise, words, world } from './world'

// The kit prints what a test logs; the mod's own code has no console to type against.
declare const console: { log: (...values: unknown[]) => void }

// The band as it really draws, read out so it can be looked at: a terminal's
// three rows as text, one line to a row. Run `claude plugin test .` and read
// the top of the output.

const row = (tree: unknown, key: string): string =>
  all(keyed(tree, key), 'Text')
    .map((t) => words(t))
    .concat(all(keyed(tree, key), 'Button').map((b) => `[ ${String(b.props?.label)} ]`))
    .join(' ')
    .replace(/\s+/g, ' ')

const show = (name: string, tree: unknown): void => {
  console.log(`\n── ${name} ${'─'.repeat(Math.max(0, 56 - name.length))}`)
  for (const key of ['row1', 'row2', 'row3']) if (keyed(tree, key) !== undefined) console.log(`   ${row(tree, key)}`)
  if (keyed(tree, 'row1') === undefined) console.log(`   ${row(tree, 'ember-hud')}`)
}

// Set EMBER_TREES=1 in a test's world to have a drawn tree printed whole, for
// rendering outside the engine. It is off by default: the trees are long.
const dump = (name: string, tree: unknown): void => {
  if (PRINT_TREES) console.log(`@@TREE ${JSON.stringify({ name, tree })}`)
}
const PRINT_TREES = false

test('the band, read out in each of its states', async ($, on) => {
  const w = world(on)
  const go = raise($)
  await go.start()

  let ui = await $.ui.mount({ ...band(112, false), surface: 'terminal' })
  show('No task', await ui.drawn())
  await ui.unmount()

  await go.prompt('Can you redesign the task band so that it is more visual?')
  await w.clock.advance(300)
  await go.plan(PLAN)
  await w.clock.advance(38_000)
  await w.step($, [{ name: 'Edit', input: { file_path: '/x/hooks/wheel.tsx' } }])

  ui = await $.ui.mount({ ...band(112), surface: 'terminal' })
  show('Working', await ui.drawn())
  await ui.unmount()
  for (const columns of [130, 100, 86, 74]) {
    const drawn = await $.ui.mount({ ...band(columns), surface: 'desktop' })
    dump(`Working, drawn, ${columns} cells`, await drawn.drawn())
    await drawn.unmount()
  }

  ui = await $.ui.mount({ ...band(72), surface: 'terminal' })
  show('Working, 72 cells', await ui.drawn())
  await ui.unmount()

  ui = await $.ui.mount({ ...band(48), surface: 'terminal' })
  show('Working, 48 cells', await ui.drawn())
  await ui.unmount()

  await w.clock.advance(60_000)
  await go.advance()
  await w.clock.advance(150)
  let drawn = await $.ui.mount({ ...band(130), surface: 'desktop' })
  dump('Mid-turn, drawn', await drawn.drawn())
  await drawn.unmount()

  await w.clock.advance(4_000)
  await go.turnOver()
  await w.clock.advance(180_000)
  ui = await $.ui.mount({ ...band(112, false), surface: 'terminal' })
  show('Needs you (the turn ended with steps left)', await ui.drawn())
  await ui.unmount()
  drawn = await $.ui.mount({ ...band(130, false), surface: 'desktop' })
  dump('Needs you, drawn', await drawn.drawn())
  await drawn.unmount()

  await go.todos(PLAN.map((s) => ({ ...s, status: 'completed' })))
  await w.clock.advance(1_500)
  ui = await $.ui.mount({ ...band(112, false), surface: 'terminal' })
  show('Done', await ui.drawn())
  await ui.unmount()
  drawn = await $.ui.mount({ ...band(130, false), surface: 'desktop' })
  dump('Done, drawn', await drawn.drawn())
  await drawn.unmount()

  expect(true).toBe(true)
})

test('the band when context is nearly full', async ($, on) => {
  const w = world(on, { context: 93 })
  const go = raise($)
  await go.start()
  await go.prompt('Redesign the task band')
  await w.clock.advance(300)
  await go.plan(PLAN)
  await w.clock.advance(12_000)
  await w.step($, [{ name: 'Bash', input: { command: 'ls', description: 'Running the width sweep' } }])

  const ui = await $.ui.mount({ ...band(112), surface: 'terminal' })
  show('Context nearly full', await ui.drawn())
  await ui.unmount()
  const drawn = await $.ui.mount({ ...band(130), surface: 'desktop' })
  dump('Context nearly full, drawn', await drawn.drawn())
  await drawn.unmount()

  expect(true).toBe(true)
})
