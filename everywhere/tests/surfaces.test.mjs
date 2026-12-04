// The surfaces: the page the band is drawn on, and the command that feeds it.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DARK, LIGHT, ORBIT_MS, RING } from '../../hooks/svg.ts'

const here = dirname(fileURLToPath(import.meta.url))
const cli = join(here, '..', 'cli.mjs')
const page = readFileSync(join(here, '..', 'band.html'), 'utf8')
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' })

// The docked window, as source and (once `sh everywhere/hud/build.sh` has been run) as built.
const hudSource = readFileSync(join(here, '..', 'hud', 'EmberHUD.swift'), 'utf8')
const hud = join(here, '..', 'hud', 'build', 'Ember HUD.app', 'Contents', 'MacOS', 'EmberHUD')
const unbuilt = existsSync(hud) ? false : 'the docked app is not built: sh everywhere/hud/build.sh'
/** Where the built app puts its card. Rectangles are [x, y, width, height], counted up from the bottom left. */
const cardFor = (given) => JSON.parse(execFileSync(hud, ['--layout', JSON.stringify(given)], { encoding: 'utf8' }))

test('the page carries the same two palettes as the drawings', () => {
  for (const palette of [DARK, LIGHT]) {
    for (const name of ['fg', 'fg2', 'fg3', 'track', 'red', 'working', 'needs', 'done']) {
      assert.ok(page.includes(palette[name]), `${name}: ${palette[name]}`)
    }
  }
})

test("the page turns the comet at the pace the drawings name, on a box the ring's size", () => {
  assert.ok(page.includes(`animation: orbit ${ORBIT_MS}ms linear infinite`))
  assert.ok(page.includes(`.dial { position: relative; flex: none; width: ${RING}px; height: ${RING}px; }`))
  assert.ok(page.includes(`<img class="orbit" alt="" width="${RING}" height="${RING}" hidden>`))
  // And holds it still for anyone who has asked for less motion.
  assert.match(page, /prefers-reduced-motion: reduce\) \{ \.orbit \{ animation: none; \} \}/)
})

test('the page is whole in itself: it loads nothing from anywhere', () => {
  assert.doesNotMatch(page, /(?:src|href)\s*=\s*["']?(?:https?:)?\/\//)
  assert.doesNotMatch(page, /@import|url\(\s*["']?(?:https?:)?\/\//)
})

test('the page is allowed nothing but the drawings it is handed', () => {
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page)?.[1] ?? ''
  const rules = Object.fromEntries(policy.split(';').map((rule) => rule.trim().split(/\s+(.*)/s).slice(0, 2)))
  // Nothing by default: no network, no frames, no fonts, no fetches.
  assert.equal(rules['default-src'], "'none'")
  // Drawings come as data, and the page's own style and script are in the page.
  assert.equal(rules['img-src'], 'data:')
  assert.equal(rules['style-src'], "'unsafe-inline'")
  assert.equal(rules['script-src'], "'unsafe-inline'")
  assert.doesNotMatch(policy, /https?:|\*|unsafe-eval/)
})

test('status --demo: the made-up tasks, as text and as data', () => {
  const text = run('status', '--demo')
  assert.ok(text.includes('Ship the offline sync fix'))
  assert.ok(text.includes('Redesign the pricing page'))
  // Not a terminal, so no colour.
  assert.equal(text.includes('\x1b'), false)

  const data = JSON.parse(run('status', '--demo', '--json'))
  assert.deepEqual(data.map((b) => b.host).sort(), ['antigravity', 'antigravity', 'codex', 'codex'])
  assert.deepEqual(data.map((b) => b.mode).sort(), ['done', 'needs-you', 'working', 'working'])
})

test('snapshot --demo: a page of bands to look at in a browser', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ember-hud-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, 'bands.html')
  assert.match(run('snapshot', out, '--demo'), /^4 bands written to /)
  const shots = JSON.parse(/ember\.gallery\((.*)\)<\/script>/s.exec(readFileSync(out, 'utf8'))?.[1] ?? 'null')
  // Each band in both palettes, and one more on a narrow card.
  assert.equal(shots.length, 9)
  assert.deepEqual([...new Set(shots.map((s) => s.scheme))].sort(), ['dark', 'light'])
  for (const shot of shots) assert.ok(shot.parts.dark.ring.startsWith('<svg '))
})

test('stream: a line of bands for as long as its reader stays', { timeout: 30_000 }, async (t) => {
  const child = spawn(process.execPath, [cli, 'stream', '--demo', '--anywhere', '--follow-stdin'], { stdio: ['pipe', 'pipe', 'ignore'] })
  t.after(() => child.kill())
  const exited = new Promise((resolve) => child.on('exit', resolve))
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no line within ten seconds')), 10_000)
    let text = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      text += chunk
      const end = text.indexOf('\n')
      if (end < 0) return
      clearTimeout(timer)
      resolve(text.slice(0, end))
    })
  })
  const { bands } = JSON.parse(first)
  assert.equal(bands.length, 4)
  for (const band of bands) {
    // --anywhere: the band goes with whichever window is in front, on whichever text box is lowest in it.
    assert.deepEqual(band.apps, ['*'])
    assert.deepEqual(band.box, { marks: [], radius: 14, lift: 124 })
    assert.deepEqual(Object.keys(band.parts.keys).sort(), ['orbit', 'ring', 'tiles', 'wheel'])
    assert.ok(band.parts.dark.ring.startsWith('<svg '))
    assert.ok(band.parts.light.wheel.startsWith('<svg '))
  }
  // Its reader goes, and it goes too: nothing is left running behind a closed window.
  child.stdin.end()
  assert.equal(await exited, 0)
})

test("the docked window's row is as tall as the page draws the band", () => {
  const row = /^private let rowHeight: CGFloat = (\d+)$/m.exec(hudSource)?.[1]
  assert.equal(row, '100')
  assert.ok(page.includes(`.gallery .card { height: ${row}px;`))
})

test('the docked window asks an app where its text box is, and never what is in it', () => {
  // Everything it asks goes through three helpers, so what it asks can be listed.
  assert.equal(hudSource.split('AXUIElementCopyAttributeValue(').length - 1, 1)
  assert.equal(hudSource.split('AXUIElementCopyMultipleAttributeValues(').length - 1, 1)
  const asked = new Set()
  for (const call of hudSource.matchAll(/\b(?:value|values|answer)\(\s*[\w.]+\s*,\s*(\[[^\]]*\]|"\w+")/g)) {
    for (const name of call[1].matchAll(/"(\w+)"/g)) asked.add(name[1])
  }
  // Windows, roles, frames, class names, where the keyboard is, a count of characters and the caret.
  assert.deepEqual([...asked].sort(), [
    'AXChildren',
    'AXDOMClassList',
    'AXFocused',
    'AXFocusedWindow',
    'AXFrame',
    'AXMainWindow',
    'AXNumberOfCharacters',
    'AXRole',
    'AXSelectedTextRange',
    'AXWindows',
  ])
  // Never a title, a value or anything else that is the person's.
  for (const name of ['AXValue', 'AXTitle', 'AXDescription', 'AXSelectedText', 'AXHelp', 'AXURL', 'AXDocument', 'AXPlaceholderValue']) {
    assert.equal(hudSource.includes(`"${name}"`), false, name)
  }
  // And the one thing it sets in another app: the switch that has an Electron app build its tree.
  const set = [...hudSource.matchAll(/AXUIElementSetAttributeValue\(\s*\w+\s*,\s*"(\w+)"/g)].map((m) => m[1])
  assert.deepEqual(set, ['AXManualAccessibility'])
})

test('the docked card: the band above the text box, and a thin frame round it', { skip: unbuilt }, () => {
  const window = [0, 0, 1800, 1130]
  // A text box 16 points off the foot of a full-screen window, as Codex has it.
  assert.deepEqual(cardFor({ window, box: [571, 16, 737, 98], radius: 18 }), {
    frame: [560, 5, 759, 212],
    hole: [8, 8, 743, 104],
    holeRadius: 21,
    onTextBox: true,
    radius: 29,
  })
  // Hard in a corner there is nothing to wrap it with: the row still sits on it.
  assert.deepEqual(cardFor({ window: [0, 0, 1200, 800], box: [0, 0, 600, 90] }), {
    frame: [-3, -3, 606, 196],
    hole: [0, 0, 606, 96],
    holeRadius: 17,
    onTextBox: true,
    radius: 17,
  })
})

test('the docked card: by the window alone where there is no text box to sit on', { skip: unbuilt }, () => {
  const window = [0, 0, 1800, 1130]
  const plain = (frame) => ({ frame, onTextBox: false, radius: 20 })
  // No text box found (or Accessibility not allowed): above where the host says its text box usually is.
  assert.deepEqual(cardFor({ window, lift: 114 }), plain([430, 124, 940, 100]))
  // One grown to fill its window leaves no room for the row, and a narrow one none to say anything in.
  assert.deepEqual(cardFor({ window: [0, 0, 1200, 800], box: [10, 10, 1180, 760] }), plain([130, 134, 940, 100]))
  assert.deepEqual(cardFor({ window: [0, 0, 1200, 800], box: [900, 16, 200, 80] }), plain([130, 134, 940, 100]))
  // Docked elsewhere by choice, the text box is not looked at.
  assert.deepEqual(cardFor({ window, box: [571, 16, 737, 98], dock: 'top' }), plain([430, 966, 940, 100]))
  // Below a window with room under it; and under the title bar of one that fills its screen, which is
  // where a band docked that way ends up, and why it sits on the text box unless told otherwise.
  assert.deepEqual(cardFor({ window: [100, 200, 1000, 700], visible: window, dock: 'below' }), plain([160, 92, 880, 100]))
  assert.deepEqual(cardFor({ window, dock: 'below' }), plain([430, 966, 940, 100]))
})
