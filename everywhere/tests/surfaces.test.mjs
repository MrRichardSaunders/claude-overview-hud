// The surfaces: the page the band is drawn on, and the command that feeds it.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DARK, LIGHT, ORBIT_MS, RING } from '../../hooks/svg.ts'

const here = dirname(fileURLToPath(import.meta.url))
const cli = join(here, '..', 'cli.mjs')
const page = readFileSync(join(here, '..', 'band.html'), 'utf8')
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' })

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
    // --anywhere: the band goes with whichever window is in front.
    assert.deepEqual(band.apps, ['*'])
    assert.deepEqual(Object.keys(band.parts.keys).sort(), ['orbit', 'ring', 'tiles', 'wheel'])
    assert.ok(band.parts.dark.ring.startsWith('<svg '))
    assert.ok(band.parts.light.wheel.startsWith('<svg '))
  }
  // Its reader goes, and it goes too: nothing is left running behind a closed window.
  child.stdin.end()
  assert.equal(await exited, 0)
})
