#!/usr/bin/env node
// Ember HUD outside Claude Code.
//
//   node everywhere/cli.mjs status            the tasks running in Codex and Antigravity, as text
//   node everywhere/cli.mjs watch             the same, kept current: for a split pane
//   node everywhere/cli.mjs stream            one line of JSON a second, for the docked window
//   node everywhere/cli.mjs snapshot out.html the bands as a page, to look at in a browser
//
// Add --demo to any of them to draw made-up tasks. Needs Node 22.18 or later
// (it runs the mod's TypeScript as it stands) and the `sqlite3` macOS ships.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { demoSessions } from './demo.mjs'
import { bandsOf, createFeed, order } from './feed.mjs'
import { rowsOf } from './text.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const [command = 'status', ...args] = process.argv.slice(2)
const has = (/** @type {string} */ flag) => args.includes(flag)
const isDemo = has('--demo')

const feed = createFeed()
const demoMotions = new Map()
const bandsAt = (/** @type {number} */ now) =>
  isDemo ? bandsOf(order(demoSessions(now, { everywhere: has('--anywhere') })), now, demoMotions) : feed.bands(now)

function text(/** @type {number} */ now) {
  const bands = bandsAt(now)
  if (bands.length === 0) return 'No task running in Codex or Antigravity.'
  const columns = process.stdout.columns ?? 100
  const hasColour = process.stdout.isTTY === true && process.env.NO_COLOR === undefined
  return bands.map((b) => rowsOf(b, columns, hasColour).join('\n')).join('\n\n')
}

if (command === 'status') {
  const now = Date.now()
  if (has('--json')) {
    const out = bandsAt(now).map((b) => ({ host: b.host, id: b.id, ...b.view, meta: b.parts.meta }))
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
  } else {
    process.stdout.write(`${text(now)}\n`)
  }
} else if (command === 'watch') {
  const paint = () => process.stdout.write(`\x1b[H\x1b[J${text(Date.now())}\n`)
  paint()
  setInterval(paint, 1000)
} else if (command === 'stream') {
  // The window that reads this closes our input when it goes: go with it.
  if (has('--follow-stdin')) {
    process.stdin.on('end', () => process.exit(0))
    process.stdin.on('error', () => process.exit(0))
    process.stdin.resume()
  }
  process.stdout.on('error', () => process.exit(0))
  let last = ''
  let saidAt = 0
  const tick = () => {
    const now = Date.now()
    const line = JSON.stringify({ bands: bandsAt(now).map((b) => ({ host: b.host, apps: b.apps, box: b.box, id: b.id, parts: b.parts })) })
    // Said again every few seconds even when nothing moved, so a reader that just arrived is not left waiting.
    if (line === last && now - saidAt < 5000) return
    last = line
    saidAt = now
    process.stdout.write(`${line}\n`)
  }
  tick()
  setInterval(tick, 1000)
} else if (command === 'snapshot') {
  const out = args.find((a) => !a.startsWith('--'))
  if (out === undefined) {
    process.stderr.write('snapshot needs a file to write, such as out.html\n')
    process.exit(2)
  }
  const bands = bandsAt(Date.now())
  const shots = []
  for (const b of bands) {
    const what = `${b.parts.meta.split(' · ')[0]}, ${b.view.mode === 'needs-you' ? 'needs you' : b.view.mode}`
    shots.push({ title: `${what} · dark`, scheme: 'dark', width: 900, parts: b.parts })
    shots.push({ title: `${what} · light`, scheme: 'light', width: 900, parts: b.parts })
  }
  const narrow = bands[0]
  if (narrow !== undefined) shots.push({ title: 'narrow window · dark', scheme: 'dark', width: 560, parts: narrow.parts })
  const page = readFileSync(join(here, 'band.html'), 'utf8').replace(
    '</body>',
    `<script>ember.gallery(${JSON.stringify(shots).replace(/</g, '\\u003c')})</script>\n</body>`,
  )
  writeFileSync(resolve(out), page)
  process.stdout.write(`${bands.length} band${bands.length === 1 ? '' : 's'} written to ${resolve(out)}\n`)
} else {
  process.stderr.write('usage: cli.mjs status | watch | stream | snapshot <file>   [--demo] [--json]\n')
  process.exit(2)
}
