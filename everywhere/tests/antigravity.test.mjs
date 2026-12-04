// The Antigravity reader, on stores made up for the purpose. Nothing here is
// read from a real conversation.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ANTIGRAVITY_APPS, ANTIGRAVITY_BOX, antigravitySessions, stamp, stepsFromTaskMd, taskRecord } from '../antigravity.mjs'

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0)
const MIN = 60_000

// A protobuf record, built a field at a time.
const varint = (n) => {
  const out = []
  let v = n
  while (v > 0x7f) {
    out.push((v % 128) | 0x80)
    v = Math.floor(v / 128)
  }
  out.push(v)
  return out
}
const key = (field, wire) => varint(field * 8 + wire)
const number = (field, n) => [...key(field, 0), ...varint(n)]
const bytesOf = (field, body) => [...key(field, 2), ...varint(body.length), ...body]
const text = (field, s) => bytesOf(field, [...Buffer.from(s, 'utf8')])
const time = (field, seconds) => bytesOf(field, [...number(1, seconds), ...number(2, 239_000_000)])
const record = (...parts) => Uint8Array.from(parts.flat())

const hasSqlite = (() => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

test('a time as the index writes it', () => {
  assert.equal(stamp('2026-12-03 18:19:00.23931+00:00'), Date.UTC(2026, 11, 3, 18, 19, 0, 239))
  assert.equal(stamp('2026-12-03 18:19:00+02:00'), Date.UTC(2026, 11, 3, 16, 19, 0))
  assert.equal(stamp(''), 0)
  assert.equal(stamp('soon'), 0)
  assert.equal(stamp(null), 0)
  assert.equal(stamp(1_796_000_000), 0)
})

test('a task record: its title and when it began, whatever else it holds', () => {
  const at = Math.floor(NOW / 1000)
  const whole = record(
    number(1, 3),
    text(2, 'a field this does not read'),
    [...key(3, 1), 1, 2, 3, 4, 5, 6, 7, 8],
    [...key(4, 5), 1, 2, 3, 4],
    text(7, '  Build the pricing page  '),
    time(8, at),
    number(15, 300),
  )
  assert.deepEqual(taskRecord(whole), { title: 'Build the pricing page', at: at * 1000 })
  assert.deepEqual(taskRecord(record(text(7, 'Später prüfen'))), { title: 'Später prüfen', at: 0 })

  // Less than a title is nothing to show, and never an error.
  assert.equal(taskRecord(record(time(8, at))), null)
  assert.equal(taskRecord(record(text(7, '   '))), null)
  assert.equal(taskRecord(new Uint8Array(0)), null)
  // Cut short inside a field, or inside a number.
  assert.equal(taskRecord(record(text(7, 'Build the pricing page')).subarray(0, 10)), null)
  assert.equal(taskRecord(Uint8Array.from([...key(7, 0), 0x80])), null)
  // A kind of field this does not know, and a title that is not text.
  assert.equal(taskRecord(record(key(2, 3), text(7, 'After a group'))), null)
  assert.equal(taskRecord(record(bytesOf(7, [0xff, 0xfe, 0xfd]))), null)
})

test('a task.md checklist is the plan', () => {
  const md = [
    '# Task',
    '',
    'Notes that are not steps.',
    '',
    '- [x] Audit the **current** page',
    '- [X] Draft three layouts <!-- id: 2 -->',
    '- [/] Build the `chosen` layout',
    '* [ ] Check it on a _phone_',
    '  - [ ] Update task_list.md',
    '- [] not a box',
    '- a plain item',
    '',
  ].join('\n')
  assert.deepEqual(stepsFromTaskMd(md), [
    { content: 'Audit the current page', status: 'completed' },
    { content: 'Draft three layouts', status: 'completed' },
    { content: 'Build the chosen layout', status: 'in_progress' },
    { content: 'Check it on a phone', status: 'pending' },
    { content: 'Update task_list.md', status: 'pending' },
  ])
  // Where none is marked as in hand, it is the first still to do.
  assert.deepEqual(stepsFromTaskMd('- [x] One\n- [ ] Two\n- [ ] Three')?.map((s) => s.status), ['completed', 'in_progress', 'pending'])
  assert.deepEqual(stepsFromTaskMd('- [x] One\n- [x] Two')?.map((s) => s.status), ['completed', 'completed'])
  assert.equal(stepsFromTaskMd('No list here.'), null)
})

test('conversations, read from the stores Antigravity keeps', { skip: !hasSqlite && 'sqlite3 is not installed' }, (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ember-hud-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, '.gemini', 'antigravity')
  mkdirSync(join(root, 'conversations'), { recursive: true })
  mkdirSync(join(root, 'brain', 'run-1'), { recursive: true })

  const when = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '+00:00')
  const row = (id, o) =>
    `insert into conversation_summaries values ('${id}', '${o.title}', ${o.steps}, '${o.status ?? 'CASCADE_RUN_STATUS_IDLE'}', ` +
    `${o.busy ?? 0}, ${o.killed ?? 0}, '${when(o.modified)}', '${when(o.asked)}', ${o.askedAt}, ${o.depth ?? 0});`
  execFileSync('sqlite3', [
    join(root, 'conversation_summaries.db'),
    'create table conversation_summaries (conversation_id text, title text, step_count integer, status text, not_fully_idle integer, ' +
      'killed integer, last_modified_time text, last_user_input_time text, last_user_input_step_index integer, nesting_depth integer);' +
      row('run-1', { title: 'Redesign the pricing page', steps: 40, status: 'CASCADE_RUN_STATUS_RUNNING', modified: NOW - 2000, asked: NOW - 7 * MIN, askedAt: 21 }) +
      row('done-1', { title: 'Tidy the notes', steps: 12, modified: NOW - MIN, asked: NOW - 5 * MIN, askedAt: 3 }) +
      row('stopped-1', { title: 'Stopped by hand', steps: 5, killed: 1, modified: NOW - 30_000, asked: NOW - 90_000, askedAt: 1 }) +
      row('stale-1', { title: 'Long over', steps: 9, modified: NOW - 20 * MIN, asked: NOW - 30 * MIN, askedAt: 0 }) +
      row('child-1', { title: 'A sub-agent', steps: 4, status: 'CASCADE_RUN_STATUS_RUNNING', modified: NOW - 1000, asked: NOW - 1000, askedAt: 0, depth: 1 }),
  ])

  const began = Math.floor((NOW - 6 * MIN) / 1000)
  const step = (idx, rec) => `insert into steps values (${idx}, 'x', 'done', ${rec === null ? 'null' : `X'${Buffer.from(rec).toString('hex')}'`});`
  execFileSync('sqlite3', [
    join(root, 'conversations', 'run-1.db'),
    'create table steps (idx integer, step_type text, status text, task_details blob);' +
      step(5, record(text(7, 'From before the person last spoke'))) +
      step(22, null) +
      step(23, record(text(7, 'Audit the current page'), time(8, began))) +
      step(30, record(text(7, 'Draft three layouts'))) +
      step(31, record(text(7, 'Draft three layouts'))),
  ])
  const checklist = join(root, 'brain', 'run-1', 'task.md')
  writeFileSync(checklist, '- [x] Audit the current page\n- [/] Draft three layouts\n- [ ] Build the chosen layout\n')

  const kept = new Map()
  const found = antigravitySessions(home, kept, NOW)
  // The sub-agent is not a conversation of the person's, and the one long over has nothing to show.
  assert.deepEqual(found.map((s) => s.id), ['antigravity:run-1', 'antigravity:stopped-1', 'antigravity:done-1'])

  const [run, stopped, done] = found
  assert.equal(run?.goal, 'Redesign the pricing page')
  assert.deepEqual(run?.apps, ANTIGRAVITY_APPS)
  assert.deepEqual(run?.box, ANTIGRAVITY_BOX)
  assert.deepEqual([run?.startedAt, run?.endedAt, run?.updatedAt], [NOW - 7 * MIN, null, NOW - 2000])
  // The tasks begun since the person last spoke, each once.
  assert.deepEqual(run?.trail.map((h) => [h.text, h.at]), [
    ['Audit the current page', began * 1000],
    ['Draft three layouts', NOW - 2000],
  ])
  assert.deepEqual(run?.steps?.map((s) => s.status), ['completed', 'in_progress', 'pending'])
  assert.deepEqual([run?.planStartedAt, run?.stepStartedAt, run?.durations], [NOW - 7 * MIN, NOW - 2000, []])
  assert.equal(run?.stepsSoFar, 18)

  assert.deepEqual([stopped?.endedAt, stopped?.wasAborted], [NOW - 30_000, true])
  assert.deepEqual([done?.endedAt, done?.wasAborted, done?.steps, done?.trail], [NOW - MIN, false, null, []])

  // The checklist moves on a minute later: the step that closed is timed.
  writeFileSync(checklist, '- [x] Audit the current page\n- [x] Draft three layouts\n- [/] Build the chosen layout\n')
  const later = antigravitySessions(home, kept, NOW + MIN)
  assert.deepEqual([later[0]?.stepStartedAt, later[0]?.durations], [NOW + MIN, [62_000]])
  assert.deepEqual([...kept.keys()].sort(), ['done-1', 'run-1', 'stopped-1'])

  // With no store to read there is nothing running, and nothing is remembered.
  assert.deepEqual(antigravitySessions(join(home, 'nowhere'), kept, NOW), [])
  assert.equal(kept.size, 0)
})
