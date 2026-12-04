// From a task to the band: what it says in each state, what it draws, and
// when a drawing has to be drawn again. Every task here is made up.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DONE_SHOWS_FOR_MS, fmtTimeOfDay } from '../../hooks/model.ts'
import { DARK, LIGHT, TURN_MS } from '../../hooks/svg.ts'
import { ANTIGRAVITY_BOX } from '../antigravity.mjs'
import { CODEX_BOX } from '../codex.mjs'
import { demoSessions } from '../demo.mjs'
import { bandsOf, createFeed, order, quietly } from '../feed.mjs'
import { rowsOf } from '../text.mjs'
import { GONE_MS, QUIET_MS, hasPlan, isLive, partsOf, plain, plainSession, viewOf } from '../view.mjs'

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0)
const MIN = 60_000

/** A Codex task with no plan, twelve minutes in. */
const session = (extra = {}) => ({
  host: 'codex',
  label: 'Codex',
  apps: ['com.openai.codex'],
  box: CODEX_BOX,
  id: 'test:open',
  goal: 'Ship the offline sync fix',
  ask: null,
  steps: null,
  planStartedAt: 0,
  stepStartedAt: 0,
  durations: [],
  trail: [
    { text: 'Reading the sync queue', did: 'Read the sync queue', next: null, at: NOW - 9 * MIN },
    { text: 'Reproducing the dropped write', did: 'Reproduced the dropped write', next: 'Patching the retry path', at: NOW - 4 * MIN },
  ],
  nowLine: 'Running npm test',
  startedAt: NOW - 12 * MIN - 20_000,
  endedAt: null,
  wasAborted: false,
  asked: null,
  context: 43,
  counts: ['14 commands', '3 edits'],
  stepsSoFar: null,
  updatedAt: NOW - 1500,
  ...extra,
})

/** An Antigravity task that keeps a checklist, on its third step of five. */
const planned = (extra = {}) =>
  session({
    host: 'antigravity',
    label: 'Antigravity',
    apps: ['com.google.antigravity'],
    box: ANTIGRAVITY_BOX,
    id: 'test:plan',
    goal: 'Redesign the pricing page',
    steps: [
      { content: 'Audit the current page', status: 'completed' },
      { content: 'Draft three layouts', status: 'completed' },
      { content: 'Build the chosen layout', status: 'in_progress' },
      { content: 'Check it on a phone', status: 'pending' },
      { content: 'Write the hand-off notes', status: 'pending' },
    ],
    planStartedAt: NOW - 7 * MIN,
    stepStartedAt: NOW - 70_000,
    durations: [140_000, 205_000],
    trail: [],
    nowLine: null,
    startedAt: NOW - 7 * MIN,
    context: null,
    counts: [],
    ...extra,
  })

const parts = (s, now = NOW, motions = new Map(), others = 0) => {
  const v = viewOf(s, now)
  assert.notEqual(v, null)
  return partsOf(s, v, now, motions, others)
}

// ------------------------------------------------------------ what it says

test('no plan, working: what is known, and nothing made up', () => {
  const s = session()
  const v = viewOf(s, NOW)
  assert.equal(v?.mode, 'working')
  assert.equal(v?.goal, 'Ship the offline sync fix')
  // The headline before, in the past tense; the one in hand; and what the agent says comes next.
  assert.deepEqual([v?.prev, v?.current, v?.next], ['Read the sync queue', 'Reproducing the dropped write', 'Patching the retry path'])
  assert.equal(v?.nowLine, 'Running npm test · 12m 20s')
  // Time so far and when it started: there is no plan to estimate an end from.
  assert.deepEqual([v?.tiles?.value, v?.tiles?.unit, v?.tiles?.label], [12, 'min', 'so far'])
  assert.deepEqual([v?.ready, v?.readyLabel], [fmtTimeOfDay(s.startedAt), 'started'])
  assert.deepEqual([v?.context, v?.isCritical], [43, false])
})

test('no plan and no headline yet: what was asked, or plainly that it is working', () => {
  assert.equal(viewOf(session({ trail: [], ask: 'Fix the login test' }), NOW)?.current, 'Fix the login test')
  const v = viewOf(session({ trail: [], nowLine: null }), NOW)
  assert.deepEqual([v?.prev, v?.current, v?.next], [null, 'Working', null])
  assert.equal(v?.nowLine, 'Thinking · 12m 20s')
})

test('a turn gone quiet, or one that asked, needs the person', () => {
  const quiet = viewOf(session({ updatedAt: NOW - 4 * MIN }), NOW)
  assert.deepEqual([quiet?.mode, quiet?.nowLine], ['needs-you', 'Quiet for 4m: it may be waiting on you'])
  assert.equal(viewOf(session({ updatedAt: NOW - QUIET_MS + 1000 }), NOW)?.mode, 'working')
  const asked = viewOf(session({ asked: 'an answer' }), NOW)
  assert.deepEqual([asked?.mode, asked?.nowLine], ['needs-you', 'Waiting on you: an answer'])
})

test('a turn that ended: finished, or stopped', () => {
  const ended = { startedAt: NOW - 9 * MIN, endedAt: NOW - 2 * MIN, updatedAt: NOW - 2 * MIN }
  const done = viewOf(session(ended), NOW)
  assert.equal(done?.mode, 'done')
  assert.deepEqual([done?.prev, done?.current, done?.next], ['Read the sync queue', 'Reproduced the dropped write', null])
  assert.equal(done?.nowLine, 'Finished in 7m')
  assert.deepEqual([done?.tiles?.value, done?.tiles?.label], [7, 'taken'])
  assert.deepEqual([done?.ready, done?.readyLabel], [fmtTimeOfDay(NOW - 2 * MIN), 'finished'])

  const stopped = viewOf(session({ ...ended, wasAborted: true }), NOW)
  assert.deepEqual([stopped?.mode, stopped?.nowLine, stopped?.readyLabel], ['needs-you', 'Stopped after 7m', 'stopped'])
  assert.deepEqual([stopped?.current, stopped?.next], ['Reproducing the dropped write', null])
})

test('a task leaves the band a while after it ends, or once it has plainly been abandoned', () => {
  const ended = (ago) => session({ endedAt: NOW - ago, updatedAt: NOW - ago })
  assert.notEqual(viewOf(ended(DONE_SHOWS_FOR_MS - 1000), NOW), null)
  assert.equal(viewOf(ended(DONE_SHOWS_FOR_MS + 1000), NOW), null)
  assert.equal(isLive(session({ updatedAt: NOW - GONE_MS + 1000 }), NOW), true)
  assert.equal(isLive(session({ updatedAt: NOW - GONE_MS - 1000 }), NOW), false)
  assert.equal(viewOf(session({ updatedAt: NOW - GONE_MS - 1000 }), NOW), null)
})

test('the tiles count minutes, then hours', () => {
  const tiles = (mins) => {
    const t = viewOf(session({ startedAt: NOW - mins * MIN }), NOW)?.tiles
    return [t?.value, t?.unit]
  }
  assert.deepEqual(tiles(0), [0, 'min'])
  assert.deepEqual(tiles(99), [99, 'min'])
  assert.deepEqual(tiles(100), [2, 'hr'])
  assert.deepEqual(tiles(134), [2, 'hr'])
  assert.deepEqual(tiles(400), [7, 'hr'])
})

test('with a plan, the band is the one Claude Code draws', () => {
  const s = planned()
  assert.equal(hasPlan(s), true)
  assert.equal(hasPlan(session()), false)
  const v = viewOf(s, NOW)
  assert.deepEqual([v?.mode, v?.total, v?.done, v?.stepNo], ['working', 5, 2, 3])
  assert.deepEqual([v?.prev, v?.current, v?.next], ['Draft three layouts', 'Build the chosen layout', 'Check it on a phone'])
  assert.equal(v?.goal, 'Redesign the pricing page')
  // With steps and their timings there is an end to estimate.
  assert.equal(v?.readyLabel, 'ready by')
  assert.notEqual(v?.tiles, null)

  const all = s.steps.map((x) => ({ ...x, status: 'completed' }))
  assert.equal(viewOf(planned({ steps: all, endedAt: NOW - MIN, updatedAt: NOW - MIN }), NOW)?.mode, 'done')
  // A turn that ended with steps still open is a plan on hold, not a finished one.
  assert.notEqual(viewOf(planned({ endedAt: NOW - MIN, updatedAt: NOW - MIN }), NOW)?.mode, 'done')
})

// ------------------------------------------------------------ what it draws

test('the drawings come in both palettes, with a comet only while there are no steps to count', () => {
  const open = parts(session())
  assert.deepEqual([open.mode, open.tone, open.keys.orbit], ['working', 'working', 'working'])
  for (const [scheme, palette] of [
    ['dark', DARK],
    ['light', LIGHT],
  ]) {
    const art = open[scheme]
    for (const svg of [art.ring, art.wheel, art.tiles, art.orbit]) {
      assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
      assert.ok(svg.includes(palette.working))
    }
    // No steps to count, so the middle of the ring says how full the context is.
    assert.match(art.ring, />43<.*>% full</)
  }

  const quiet = parts(session({ updatedAt: NOW - 4 * MIN }))
  assert.deepEqual([quiet.tone, quiet.dark.orbit, quiet.keys.orbit], ['needs', null, ''])
  assert.ok(quiet.dark.ring.includes(DARK.needs))

  const plan = parts(planned())
  assert.deepEqual([plan.dark.orbit, plan.light.orbit, plan.keys.orbit], [null, null, ''])
  assert.match(plan.dark.ring, />3<.*>of 5</)

  const done = parts(session({ startedAt: NOW - 9 * MIN, endedAt: NOW - 2 * MIN, updatedAt: NOW - 2 * MIN }))
  assert.deepEqual([done.tone, done.dark.orbit], ['done', null])

  // Neither a context reading nor a plan: the steps the tool has taken, where it counts them.
  assert.match(parts(session({ context: null, stepsSoFar: 18 })).dark.ring, />18<.*>steps</)
})

test('the words that sit among the drawings', () => {
  const open = parts(session(), NOW, new Map(), 1)
  assert.equal(open.goal, 'Ship the offline sync fix')
  // The context is in the ring already, so it is not said twice.
  assert.equal(open.meta, 'Codex · 14 commands · 3 edits · +1 more running')
  assert.equal(open.alert, null)
  assert.equal(open.now, 'Running npm test · 12m 20s')
  assert.deepEqual([open.unit, open.tilesLabel, open.readyLabel], ['min', 'so far', 'started'])
  assert.equal(
    open.alt,
    'Codex: Ship the offline sync fix. Before: Read the sync queue. Now: Reproducing the dropped write. ' +
      'Next: Patching the retry path. Running npm test · 12m 20s.',
  )

  // Nearly full is said out loud, in the alert colour.
  const full = parts(session({ context: 96 }))
  assert.deepEqual([full.alert, full.meta], ['context 96%, nearly full', 'Codex · 14 commands · 3 edits'])
  // With a plan the ring counts steps, so the context goes among the words.
  assert.equal(parts(planned({ context: 43 })).meta, 'Antigravity · context 43%')
})

test('a drawing keeps its key until it has to be drawn again', () => {
  const motions = new Map()
  const s = session()
  const first = parts(s, NOW, motions)
  const second = parts(s, NOW + 1000, motions)
  assert.deepEqual(second.keys, first.keys)
  assert.notEqual(second.now, first.now)
  assert.equal(first.dark.wheel.includes('@keyframes'), false)

  // A new headline turns the wheel: a new key, and a drawing that carries the turn.
  s.trail.push({ text: 'Patching the retry path', did: 'Patched the retry path', next: null, at: NOW + 2000 })
  const turned = parts(s, NOW + 2000, motions)
  assert.notEqual(turned.keys.wheel, second.keys.wheel)
  assert.ok(turned.dark.wheel.includes('@keyframes turn'))
  // Nothing else is drawn again for it.
  assert.deepEqual([turned.keys.ring, turned.keys.tiles, turned.keys.orbit], [second.keys.ring, second.keys.tiles, second.keys.orbit])

  // Once the turn is over the key holds, so a surface leaves the drawing that carried it alone.
  const settled = parts(s, NOW + 2000 + TURN_MS + 100, motions)
  assert.equal(settled.keys.wheel, turned.keys.wheel)
  assert.equal(settled.dark.wheel.includes('@keyframes'), false)

  // The next minute rolls the tiles, and only the tiles.
  const rolled = parts(s, NOW + 45_000, motions)
  assert.notEqual(rolled.keys.tiles, settled.keys.tiles)
  assert.deepEqual([rolled.keys.wheel, rolled.keys.ring], [settled.keys.wheel, settled.keys.ring])
  assert.ok(rolled.dark.tiles.includes('@keyframes'))
})

// ------------------------------------------------------------ words from outside

const ESC = '\x1b'
/** Anything that can steer a terminal or reorder what is on screen. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/

test("an agent's words are made plain: one line, with nothing in it that steers a terminal", () => {
  assert.equal(plain(`${ESC}[31mRed${ESC}[0m alert`), 'Red alert')
  // A sequence that would retitle the window, and one that would make a link of the text.
  assert.equal(plain(`Title${ESC}]0;gone\x07 here`), 'Title here')
  assert.equal(plain(`a ${ESC}]8;;https://example.com${ESC}\\link${ESC}]8;;${ESC}\\ b`), 'a link b')
  // The one-character forms of the same, and the plain controls.
  assert.equal(plain('c1\u009b31m red, \u009d0;gone\u009c title'), 'c1 red,  title')
  assert.equal(plain('bell\x07 back\x08 nul\x00 del\x7f'), 'bell back nul del')
  assert.equal(plain('one\ntwo\tthree\r\nfour\u2028five'), 'one two three four five')
  // A mark that would show what follows it backwards.
  assert.equal(plain('safe \u202egnp.exe'), 'safe gnp.exe')
  // Half a character, left by a cut through an emoji.
  assert.equal(plain('cut \ud83d'), 'cut')
  assert.equal(plain(`  ${ESC}[2J  `), '')
  // What is not a control is left as it is: other scripts, joined emoji.
  for (const text of ['Später prüfen', 'Проверить сборку', 'ビルドを確認', 'نص عربي', 'Pair 👩‍💻 on it']) assert.equal(plain(text), text)
  // Said twice is the same as said once.
  const mess = `${ESC}[1mA${ESC}]0;x\x07\tB\u202e\x00`
  assert.equal(plain(plain(mess)), plain(mess))
})

test('a task whose words were all noise still has something to say', () => {
  const s = plainSession(
    session({
      goal: `${ESC}[2J`,
      ask: '\x07',
      nowLine: '\x00',
      asked: `${ESC}[0m`,
      counts: ['3 edits', '\x07'],
      trail: [
        { text: 'Reading the queue', did: '\x00', next: `${ESC}[0m`, at: NOW },
        { text: `${ESC}[2J`, did: null, next: null, at: NOW },
      ],
      steps: [
        { content: 'Audit the page', status: 'completed' },
        { content: '\x07', status: 'in_progress' },
      ],
    }),
  )
  assert.deepEqual([s.goal, s.ask, s.nowLine, s.asked, s.counts], ['Codex', null, null, 'an answer', ['3 edits']])
  assert.deepEqual(s.trail, [{ text: 'Reading the queue', did: null, next: null, at: NOW }])
  // A step keeps its place in the count, under a name that can be read.
  assert.deepEqual(s.steps, [
    { content: 'Audit the page', status: 'completed' },
    { content: 'Step 2', status: 'in_progress' },
  ])
})

test('a hostile task draws as plain text on every surface', () => {
  const hostile = session({
    goal: `Ship it${ESC}]0;gone\x07${ESC}[2J`,
    trail: [
      { text: `${ESC}[31mReading`, did: `Read${ESC}[0m the queue\x00`, next: 'Next\u202e txet', at: NOW - 9 * MIN },
      { text: 'Running <script>alert(1)</script> & "more"\x07', did: null, next: null, at: NOW - 4 * MIN },
    ],
    nowLine: `Running printf '${ESC}[5m'\r\nrm -rf`,
    counts: [`14 commands${ESC}[1m`, '\x07'],
  })
  const [band] = bandsOf([hostile], NOW, new Map())
  assert.equal(band.view.goal, 'Ship it')
  assert.deepEqual([band.view.prev, band.view.current, band.view.next], ['Read the queue', 'Running <script>alert(1)</script> & "more"', null])
  assert.equal(band.view.nowLine, "Running printf '' rm -rf · 12m 20s")
  assert.equal(band.parts.meta, 'Codex · 14 commands')

  // Nothing a surface is handed carries a control character, whatever it was read from.
  JSON.stringify(band, (_, value) => {
    if (typeof value === 'string') assert.equal(CONTROL.test(value), false, JSON.stringify(value).slice(0, 120))
    return value
  })
  // In a drawing, markup is text.
  for (const scheme of ['dark', 'light']) {
    const wheel = band.parts[scheme].wheel
    assert.ok(wheel.includes('Running &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;more&quot;'))
    assert.equal(wheel.includes('<script'), false)
  }
  // In a terminal, the only escapes are the band's own colours.
  for (const row of rowsOf(band, 120, false)) assert.equal(CONTROL.test(row), false, row)
  for (const row of rowsOf(band, 120, true)) {
    assert.ok(row.includes(`${ESC}[`))
    assert.equal(CONTROL.test(row.replace(/\x1b\[[0-9;]*m/g, '')), false, JSON.stringify(row))
  }
})

// ------------------------------------------------------------ several at once

test('running before finished, the most lately active first, with a note of what else is running', () => {
  const a = session({ id: 'a', updatedAt: NOW - 5000 })
  const b = session({ id: 'b', updatedAt: NOW - 1000 })
  const c = session({ id: 'c', startedAt: NOW - 9 * MIN, endedAt: NOW - 500, updatedAt: NOW - 500 })
  const d = planned({ id: 'd', updatedAt: NOW - 3000 })
  const list = order([a, c, d, b])
  assert.deepEqual(list.map((s) => s.id), ['b', 'd', 'a', 'c'])

  const motions = new Map([['gone', { index: 0, rollFrom: 0, rollAt: 0, mins: null, minsFrom: null, minsAt: 0 }]])
  const bands = bandsOf(list, NOW, motions)
  assert.deepEqual(
    bands.map((x) => [x.id, x.host, x.parts.meta.endsWith('+1 more running')]),
    [
      ['b', 'codex', true],
      ['d', 'antigravity', false],
      ['a', 'codex', true],
      ['c', 'codex', false],
    ],
  )
  assert.deepEqual(bands[0]?.apps, ['com.openai.codex'])
  // Each carries what its host says of its text box, for the docked window to sit on.
  assert.deepEqual(bands.map((x) => x.box), [CODEX_BOX, ANTIGRAVITY_BOX, CODEX_BOX, CODEX_BOX])
  // What is no longer listed is forgotten.
  assert.deepEqual([...motions.keys()].sort(), ['a', 'b', 'c', 'd'])
  // A task with nothing left to show draws no band.
  assert.deepEqual(bandsOf([session({ endedAt: NOW - 11 * MIN, updatedAt: NOW - 11 * MIN })], NOW, new Map()), [])
})

test('each host says how its text box is told apart, within what the docked window will take', () => {
  for (const box of [CODEX_BOX, ANTIGRAVITY_BOX]) {
    assert.ok(box.marks.length > 0 && box.marks.every((mark) => typeof mark === 'string' && mark.length > 0))
    // The window keeps a corner or a lift only within these, and falls back to its own outside them.
    assert.ok(box.radius >= 0 && box.radius <= 60, `radius ${box.radius}`)
    assert.ok(box.lift >= 40 && box.lift <= 600, `lift ${box.lift}`)
  }
  assert.deepEqual(
    demoSessions(NOW).map((s) => s.box),
    demoSessions(NOW).map((s) => (s.host === 'codex' ? CODEX_BOX : ANTIGRAVITY_BOX)),
  )
  // Shown over any app at all, a made-up task names no class: the lowest text area in the window will do.
  for (const s of demoSessions(NOW, { everywhere: true })) assert.deepEqual(s.box, { marks: [], radius: 14, lift: 124 })
})

test('a reader that cannot read shows nothing, says so once, and stops nothing else', (t) => {
  const notes = []
  t.mock.method(process.stderr, 'write', (text) => {
    notes.push(String(text))
    return true
  })
  const fail = () => {
    throw new Error('not the shape it was')
  }
  assert.deepEqual(quietly('a made-up store', fail, []), [])
  assert.deepEqual(quietly('a made-up store', fail, []), [])
  assert.deepEqual(notes, ['ember-hud: a made-up store could not be read (not the shape it was)\n'])
  assert.equal(quietly('a made-up store', () => 7, 0), 7)

  // A machine with neither tool on it has nothing running, and that is not an error.
  const feed = createFeed({ home: '/nowhere/at/all' })
  assert.deepEqual(feed.bands(NOW), [])
  assert.deepEqual(feed.sessions(NOW + 5000), [])
  assert.equal(notes.length, 1)
})

test('the band as three lines of text, within the width it is given', () => {
  const bands = bandsOf(order(demoSessions(NOW)), NOW, new Map())
  assert.deepEqual(bands.map((b) => b.view.mode).sort(), ['done', 'needs-you', 'working', 'working'])
  for (const columns of [40, 60, 100, 160]) {
    for (const band of bands) {
      const rows = rowsOf(band, columns, false)
      assert.equal(rows.length, 3)
      for (const row of rows) {
        assert.ok([...row].length <= columns, `${columns}: ${row}`)
        assert.equal(row.includes('\x1b'), false)
      }
    }
  }
  const band = bands[0]
  assert.ok(rowsOf(band, 100, false)[0].includes(band.view.goal))
  assert.ok(rowsOf(band, 100, false)[1].includes(band.view.current))
  // Colour is only for a terminal that is being looked at.
  assert.ok(rowsOf(band, 100, true)[0].includes('\x1b['))
})
