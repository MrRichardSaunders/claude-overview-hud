// The Codex reader, on logs made up for the purpose. Nothing here is read from
// a real session.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { goalFromPrompt } from '../../hooks/model.ts'
import {
  CODEX_APPS,
  CODEX_BOX,
  PIECE,
  Rollout,
  codexSession,
  codexSessions,
  codexThreads,
  commandIn,
  doing,
  emptyLog,
  emptyTurn,
  fold,
  headline,
  labelsIn,
  noteCode,
  planIn,
} from '../codex.mjs'
import { createFeed } from '../feed.mjs'
import { rowsOf } from '../text.mjs'

const T0 = Date.UTC(2026, 11, 3, 10, 0, 0)
const PROMPT = 'Please fix the flaky login test in the auth service and add coverage'

let ordinal = 0
/** One line of a rollout, as Codex writes it. */
const line = (type, payload, at = T0) => JSON.stringify({ timestamp: new Date(at).toISOString(), ordinal: ordinal++, type, payload })
const event = (payload, at) => line('event_msg', payload, at)
const item = (payload, at) => line('response_item', payload, at)
const said = (text, at) => event({ type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text }] } }, at)
const started = (at, window = 400_000) => event({ type: 'task_started', started_at: Math.floor(at / 1000), model_context_window: window }, at)
const tokens = (total, at) => event({ type: 'token_count', info: { last_token_usage: { total_tokens: total }, model_context_window: 400_000 } }, at)
const summary = (...labels) => `await tools.mcp__codex_app__update_running_summary({ labels: ${JSON.stringify(labels)} })`
const code = (src, at) => item({ type: 'custom_tool_call', name: 'exec', input: src, call_id: 'c1' }, at)
const call = (name, args, at) => item({ type: 'function_call', name, arguments: JSON.stringify(args), call_id: 'c2' }, at)
/** A tool's result: by far the most of what a rollout holds, and none of it read. */
const output = (bytes) => item({ type: 'function_call_output', call_id: 'c2', output: 'x'.repeat(bytes) })
/** A tool's result that is exactly `bytes` long, its line end included. */
const outputOf = (bytes) => {
  const bare = JSON.stringify({ timestamp: new Date(T0).toISOString(), ordinal: 0, type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: '' } })
  return `${bare.replace('"output":""', `"output":"${'x'.repeat(bytes - bare.length - 1)}"`)}\n`
}
const read = (lines) => lines.reduce((log, text) => fold(log, text), emptyLog())

const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ember-hud-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const hasSqlite = (() => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

// ------------------------------------------------- the agent's running summary

test('the running summary: one headline in two tenses, or what is in hand and what follows', () => {
  assert.deepEqual(headline(['Checking', 'Checked', 'the build']), { text: 'Checking the build', did: 'Checked the build', next: null })
  assert.deepEqual(headline(['Reading the sync queue', 'Patching the retry path']), {
    text: 'Reading the sync queue',
    did: null,
    next: 'Patching the retry path',
  })
  // Three phrases are not a verb in two tenses.
  assert.deepEqual(headline(['Reading files', 'Running tests', 'Writing notes']), { text: 'Reading files', did: null, next: 'Running tests' })
  assert.deepEqual(headline(['  Tidying up  ']), { text: 'Tidying up', did: null, next: null })
  assert.equal(headline([]), null)
  assert.equal(headline(['', '  ']), null)
})

test('labels are read out of the code that sets them, whatever quotes it uses', () => {
  assert.deepEqual(labelsIn(`({ labels: ["Checking", "Checked", "the build"] })`), ['Checking', 'Checked', 'the build'])
  assert.deepEqual(labelsIn(`({labels:['Reading', 'Read', \`the "plan" file\`]})`), ['Reading', 'Read', 'the "plan" file'])
  assert.deepEqual(labelsIn(`({ "labels": ["Saying \\"hello\\"", 'It\\'s done'] })`), ['Saying "hello"', "It's done"])
  // A bracket inside a label does not end the list, and the list ends where it ends.
  assert.deepEqual(labelsIn(`({ labels: ["Fixing [draft] notes", "Next"], other: ["not a label"] })`), ['Fixing [draft] notes', 'Next'])
  assert.deepEqual(labelsIn(`tools.exec_command({ cmd: "ls" })`), [])
})

test('a plan is read out of the code that sets it', () => {
  const src =
    `await tools.update_plan({ explanation: "why", plan: [{ step: "Read the queue", status: "completed" }, ` +
    `{ step: 'Patch the retry path', status: 'in_progress' }, { "step": "Run the tests", "status": "pending" }, ` +
    `{ step: "Ship it", status: "someday" }, { step: "  ", status: "pending" }] })`
  assert.deepEqual(planIn(src), [
    { content: 'Read the queue', status: 'completed' },
    { content: 'Patch the retry path', status: 'in_progress' },
    { content: 'Run the tests', status: 'pending' },
    { content: 'Ship it', status: 'pending' },
  ])
  assert.equal(planIn(`tools.exec_command({ cmd: "ls" })`), null)
  assert.equal(planIn(`({ plan: [] })`), null)
})

// ------------------------------------------------------------ what it is doing

test('a tool call is said in plain words', () => {
  assert.equal(doing('exec_command', `{ cmd: "npm test", workdir: "/repo" })`), 'Running npm test')
  assert.equal(doing('exec_command', `{ cmd: "npm test\\nnpm run lint" })`), 'Running npm test')
  assert.equal(doing('exec_command', `{ workdir: "/repo" })`), 'Running a command')
  assert.equal(doing('apply_patch'), 'Editing files')
  assert.equal(doing('wait_agent'), 'Waiting on a sub-agent')
  assert.equal(doing('mcp__github__create_pull_request'), 'Using create pull request')
  // A connector's tool sometimes carries an id of its own: that is not a word.
  assert.equal(doing('mcp__codex_app__automation_update_0123abcd4567'), 'Using automation update')
  assert.equal(doing('mcp__server'), 'Using a connector')
  assert.equal(doing('something_new'), null)
})

test("a piece of the agent's code: its headline, what it runs and what it edits", () => {
  const t = emptyTurn()
  noteCode(
    t,
    `${summary('Checking', 'Checked', 'the build')}\nconst r = await tools.exec_command({ cmd: "npm test" })\nawait tools.apply_patch({ patch: "..." })`,
    T0,
  )
  assert.deepEqual(t.trail, [{ text: 'Checking the build', did: 'Checked the build', next: null, at: T0 }])
  assert.deepEqual([t.commands, t.edits], [1, 1])
  assert.equal(t.nowLine, 'Editing files')

  // The same headline said again is not a new one.
  noteCode(t, summary('Checking', 'Checked', 'the build'), T0 + 1000)
  assert.equal(t.trail.length, 1)
  noteCode(t, summary('Fixing', 'Fixed', 'the retry path'), T0 + 2000)
  assert.deepEqual(t.trail.map((h) => h.text), ['Checking the build', 'Fixing the retry path'])
  // A headline alone leaves what it is doing as it was.
  assert.equal(t.nowLine, 'Editing files')
})

test('a plan kept in code times its steps as they close', () => {
  const t = emptyTurn()
  const plan = (...statuses) => `await tools.update_plan({ plan: [${statuses.map((s, i) => `{ step: "Step ${i + 1}", status: "${s}" }`).join(', ')}] })`
  noteCode(t, plan('in_progress', 'pending', 'pending'), T0)
  assert.deepEqual([t.planStartedAt, t.stepStartedAt, t.durations], [T0, T0, []])
  noteCode(t, plan('completed', 'in_progress', 'pending'), T0 + 90_000)
  assert.deepEqual([t.planStartedAt, t.stepStartedAt, t.durations], [T0, T0 + 90_000, [90_000]])
  // The same plan sent again changes nothing.
  noteCode(t, plan('completed', 'in_progress', 'pending'), T0 + 100_000)
  assert.deepEqual([t.stepStartedAt, t.durations], [T0 + 90_000, [90_000]])
  assert.deepEqual(t.steps?.map((s) => s.status), ['completed', 'in_progress', 'pending'])
})

// ------------------------------------------------------------ folding the log

test('a turn, folded from its log', () => {
  const log = read([
    said(PROMPT, T0),
    started(T0 + 400),
    tokens(172_000, T0 + 1000),
    item({ type: 'reasoning', summary: [] }, T0 + 2000),
    code(summary('Reading the test', 'Running it in a loop'), T0 + 3000),
    call('exec_command', { cmd: 'npm test' }, T0 + 4000),
    call('apply_patch', { patch: '...' }, T0 + 5000),
    call('spawn_agent', { task: 'look at the fixtures' }, T0 + 6000),
    output(2000),
    item({ type: 'message', role: 'assistant', content: [] }, T0 + 7000),
    'not a record at all',
    '',
  ])
  const t = log.turn
  assert.equal(t.startedAt, T0 + 400)
  assert.equal(t.prompt, PROMPT)
  assert.equal(t.endedAt, null)
  assert.deepEqual(t.trail.map((h) => [h.text, h.next]), [['Reading the test', 'Running it in a loop']])
  assert.deepEqual([t.commands, t.edits, t.agents], [1, 1, 1])
  assert.equal(t.nowLine, 'Writing')
  assert.deepEqual([log.tokens, log.window], [172_000, 400_000])
  assert.deepEqual([log.firstAt, log.lastAt], [T0, T0 + 7000])
})

test('a plan sent as a plain tool call is read the same way', () => {
  const plan = [
    { step: 'Read the queue', status: 'completed' },
    { step: 'Patch it', status: 'in_progress' },
  ]
  const log = read([started(T0), call('update_plan', { plan }, T0 + 1000)])
  assert.deepEqual(log.turn.steps, [
    { content: 'Read the queue', status: 'completed' },
    { content: 'Patch it', status: 'in_progress' },
  ])
  assert.equal(log.turn.planStartedAt, T0 + 1000)
})

test('a command sent as a plain tool call says which command, in each form Codex has sent one', () => {
  assert.equal(commandIn({ cmd: 'npm test', workdir: '/repo' }), 'npm test')
  assert.equal(commandIn({ command: 'git status' }), 'git status')
  // The shell that carries a command is not the command.
  assert.equal(commandIn({ command: ['bash', '-lc', 'npm run lint'] }), 'npm run lint')
  assert.equal(commandIn({ command: ['/bin/zsh', '-c', 'make'] }), 'make')
  assert.equal(commandIn({ command: ['ls', '-la', 'src'] }), 'ls -la src')
  assert.equal(commandIn({ command: ['grep', '-c', 'TODO', 'notes.md'] }), 'grep -c TODO notes.md')
  for (const none of [{}, null, { command: [] }, { command: ['ls', 4] }, { cmd: 7 }]) assert.equal(commandIn(none), null)

  const now = (name, args) => {
    const log = read([started(T0), call(name, args, T0 + 1000)])
    return [log.turn.commands, log.turn.nowLine]
  }
  assert.deepEqual(now('exec_command', { cmd: 'npm test' }), [1, 'Running npm test'])
  assert.deepEqual(now('shell', { command: ['bash', '-lc', 'npm run lint'], workdir: '/repo' }), [1, 'Running npm run lint'])
  assert.deepEqual(now('shell_command', { command: '\n  git status\ngit diff' }), [1, 'Running git status'])
  // Still a command where it cannot be told which.
  assert.deepEqual(now('shell', {}), [1, 'Running a command'])
  const unread = read([started(T0), item({ type: 'function_call', name: 'exec_command', arguments: '{"cmd":', call_id: 'c2' }, T0 + 1000)])
  assert.deepEqual([unread.turn.commands, unread.turn.nowLine], [1, 'Running a command'])
  // A long one is cut short, not left out.
  const long = now('exec_command', { cmd: `node scripts/${'very-'.repeat(12)}long.mjs` })[1]
  assert.ok(long.startsWith('Running node scripts/very-') && long.endsWith('…') && long.length <= 48, long)
})

test('a question to the person holds the turn until it is answered', () => {
  const log = read([said('Pick a layout and build it', T0), started(T0 + 300), call('request_user_input', { questions: [] }, T0 + 1000)])
  assert.equal(log.turn.asked, 'an answer')
  fold(log, said('Use the second one', T0 + 60_000))
  assert.equal(log.turn.asked, null)
  assert.equal(log.turn.prompt, 'Pick a layout and build it')
})

test('a turn ends once, and nothing after it is read into it', () => {
  const log = read([
    started(T0),
    call('exec_command', { cmd: 'ls' }, T0 + 1000),
    event({ type: 'task_complete' }, T0 + 2000),
    call('exec_command', { cmd: 'ls' }, T0 + 3000),
  ])
  assert.deepEqual([log.turn.endedAt, log.turn.wasAborted, log.turn.commands], [T0 + 2000, false, 1])

  const stopped = read([started(T0), event({ type: 'turn_aborted', reason: 'interrupted' }, T0 + 500)])
  assert.deepEqual([stopped.turn.endedAt, stopped.turn.wasAborted], [T0 + 500, true])
  // The turn after it starts clean.
  fold(stopped, started(T0 + 9000))
  assert.deepEqual(stopped.turn, { ...emptyTurn(), startedAt: T0 + 9000 })
})

test('a thread and the reading of its log, as the band takes a task', () => {
  const log = read([
    said(PROMPT, T0),
    started(T0 + 400),
    tokens(172_000, T0 + 1000),
    code(summary('Checking', 'Checked', 'the build'), T0 + 2000),
    call('exec_command', { cmd: 'npm test' }, T0 + 3000),
    call('exec_command', { cmd: 'npm run lint' }, T0 + 4000),
    call('apply_patch', {}, T0 + 5000),
  ])
  const named = codexSession({ id: 't1', name: 'Login test fix', title: PROMPT }, log, T0 + 9000)
  assert.equal(named?.id, 'codex:t1')
  // The app it belongs to, and how that app's text box is told apart: what the docked window goes by.
  assert.deepEqual([named?.apps, named?.box], [CODEX_APPS, CODEX_BOX])
  // A thread's name is the line that holds still; what this turn was asked sits under it.
  assert.equal(named?.goal, 'Login test fix')
  assert.equal(named?.ask, goalFromPrompt(PROMPT))
  assert.equal(named?.context, 43)
  assert.deepEqual(named?.counts, ['2 commands', '1 edit'])
  assert.equal(named?.updatedAt, T0 + 9000)
  assert.equal(named?.stepsSoFar, null)

  const unnamed = codexSession({ id: 't2', name: null, title: null }, log, 0)
  assert.equal(unnamed?.goal, goalFromPrompt(PROMPT))
  assert.equal(unnamed?.ask, null)
  assert.equal(unnamed?.updatedAt, T0 + 5000)
  // A thread with no turn in its log has nothing to show.
  assert.equal(codexSession({ id: 't3', name: 'Empty', title: null }, emptyLog(), 0), null)
})

// ------------------------------------------------------------ tailing a rollout

test('a rollout is picked up at the turn in hand, then followed as it grows', (t) => {
  const path = join(scratch(t), 'rollout.jsonl')
  writeFileSync(
    path,
    `${[
      started(T0),
      code(summary('Old work', 'More old work'), T0 + 1000),
      event({ type: 'task_complete' }, T0 + 2000),
      said('Ship the fix', T0 + 60_000),
      started(T0 + 60_400),
      code(summary('Checking', 'Checked', 'the build'), T0 + 61_000),
    ].join('\n')}\n`,
  )
  const r = new Rollout(path)
  let log = r.read()
  assert.equal(log.turn.startedAt, T0 + 60_400)
  assert.equal(log.turn.prompt, 'Ship the fix')
  assert.deepEqual(log.turn.trail.map((h) => h.text), ['Checking the build'])
  assert.ok(r.changedAt > 0)

  // Half a line is not a record yet.
  const next = call('exec_command', { cmd: 'npm test' }, T0 + 62_000)
  appendFileSync(path, next.slice(0, 40))
  assert.equal(r.read().turn.commands, 0)
  appendFileSync(path, `${next.slice(40)}\n`)
  log = r.read()
  assert.deepEqual([log.turn.commands, log.turn.nowLine], [1, 'Running npm test'])

  // Nothing new written, nothing read.
  const at = r.offset
  r.read()
  assert.equal(r.offset, at)

  // A file replaced by a shorter one is read from its start again.
  writeFileSync(path, `${started(T0 + 120_000)}\n`)
  log = r.read()
  assert.deepEqual([log.turn.startedAt, log.turn.commands, log.turn.trail], [T0 + 120_000, 0, []])

  // A rollout that is not there reads as nothing, and is not an error.
  assert.equal(new Rollout(join(path, 'gone')).read().turn.startedAt, 0)
})

test('a turn that began several pieces back in a long log is still found', (t) => {
  const path = join(scratch(t), 'rollout.jsonl')
  const result = `${output(64_000)}\n`
  writeFileSync(
    path,
    `${started(T0)}\n` +
      result.repeat(20) +
      `${[said('Ship the fix', T0 + 60_000), started(T0 + 60_400), code(summary('Checking', 'Checked', 'the build'), T0 + 61_000)].join('\n')}\n` +
      result.repeat(Math.ceil((PIECE * 1.25) / result.length)) +
      `${call('exec_command', { cmd: 'npm test' }, T0 + 62_000)}\n`,
  )
  const turn = new Rollout(path).read().turn
  assert.equal(turn.startedAt, T0 + 60_400)
  assert.equal(turn.prompt, 'Ship the fix')
  assert.deepEqual(turn.trail.map((h) => h.text), ['Checking the build'])
  assert.equal(turn.commands, 1)
})

test('a record that lies across the join of two pieces is found', (t) => {
  const path = join(scratch(t), 'rollout.jsonl')
  const record = `${started(T0 + 60_400)}\n`
  const mark = record.indexOf('"payload":{"type":"task_started"')
  // The join falls ten bytes into the words the turn is looked for by.
  const after = PIECE + 10 - (record.length - mark)
  writeFileSync(path, `${started(T0)}\n${output(1000)}\n${record}${outputOf(after)}`)
  const r = new Rollout(path)
  const size = statSync(path).size
  // Without the overlap between pieces this would be the turn before it.
  assert.deepEqual(r.turnStart(size), { at: size - PIECE - 10, isFound: true })
  assert.equal(r.read().turn.startedAt, T0 + 60_400)
})

test('a log with no turn start in reach still gives a turn, from the first record read', (t) => {
  const path = join(scratch(t), 'rollout.jsonl')
  writeFileSync(path, `${[code(summary('Checking', 'Checked', 'the build'), T0 + 5000), call('exec_command', { cmd: 'ls' }, T0 + 6000)].join('\n')}\n`)
  const turn = new Rollout(path).read().turn
  assert.deepEqual([turn.startedAt, turn.commands], [T0 + 5000, 1])
})

test('a line too long to hold is passed over, and what its head says still counts', (t) => {
  const path = join(scratch(t), 'rollout.jsonl')
  // A command whose arguments run to megabytes: longer than two pieces of the file.
  const huge = call('exec_command', { cmd: 'x'.repeat(2 * PIECE + (1 << 20)) }, T0 + 1000)
  writeFileSync(path, `${[started(T0), huge, call('apply_patch', {}, T0 + 2000)].join('\n')}\n`)
  const r = new Rollout(path)
  const turn = r.read().turn
  assert.deepEqual([turn.startedAt, turn.commands, turn.edits], [T0, 1, 1])
  assert.deepEqual([r.carry.length, r.isSkipping], [0, false])

  // The same while following: the long line arrives in parts, and is never held whole.
  appendFileSync(path, huge.slice(0, PIECE + 5000))
  r.read()
  appendFileSync(path, huge.slice(PIECE + 5000, 2 * PIECE))
  r.read()
  assert.deepEqual([r.isSkipping, r.carry.length < 1000], [true, true])
  appendFileSync(path, `${huge.slice(2 * PIECE)}\n${call('apply_patch', {}, T0 + 3000)}\n`)
  const after = r.read().turn
  assert.deepEqual([after.commands, after.edits, r.isSkipping], [2, 2, false])
})

// ------------------------------------------------------------ finding threads

test('threads come from the newest index, without the archived ones or the sub-agents', { skip: !hasSqlite && 'sqlite3 is not installed' }, (t) => {
  const home = scratch(t)
  const codex = join(home, '.codex')
  mkdirSync(codex)
  const table = 'create table threads (id text, rollout_path text, name text, title text, archived integer, source text, updated_at_ms integer);'
  const text = (value) => (value === undefined ? 'null' : `'${value}'`)
  const row = (id, o = {}) =>
    `insert into threads values ('${id}', '${join(codex, `${id}.jsonl`)}', ${text(o.name)}, ${text(o.title)}, ${o.archived ?? 0}, '${o.source ?? '"cli"'}', ${o.at});`
  execFileSync('sqlite3', [join(codex, 'state_4.sqlite'), table + row('from-the-old-index', { at: 99 })])
  execFileSync('sqlite3', [
    join(codex, 'state_5.sqlite'),
    table +
      row('a', { name: 'Sync fix', at: 30 }) +
      row('b', { name: 'Archived', archived: 1, at: 40 }) +
      row('c', { name: 'A sub-agent', source: '{"subagent":{"parent":"a"}}', at: 50 }) +
      row('d', { title: 'Tidy the release notes', at: 20 }) +
      row('e', { name: '   ', at: 10 }),
  ])
  assert.deepEqual(
    codexThreads(home).map((x) => [x.id, x.name, x.title]),
    [
      ['a', 'Sync fix', null],
      ['d', null, 'Tidy the release notes'],
      ['e', null, null],
    ],
  )
  assert.deepEqual(codexThreads(join(home, 'nowhere')), [])

  // Only a thread with a turn in its log becomes a task.
  writeFileSync(join(codex, 'a.jsonl'), `${[said('Ship the fix', T0), started(T0 + 400), code(summary('Checking', 'Checked', 'the build'), T0 + 1000)].join('\n')}\n`)
  const readers = new Map()
  assert.deepEqual(
    codexSessions(home, readers).map((s) => [s.id, s.goal, s.trail.length]),
    [['codex:a', 'Sync fix', 1]],
  )
  assert.equal(readers.size, 3)
  // A thread that has left the index takes its reader with it.
  codexSessions(home, readers, [])
  assert.equal(readers.size, 0)
})

// ------------------------------------------------------------ words from outside

test('what an agent writes reaches a terminal as text, and as nothing else', { skip: !hasSqlite && 'sqlite3 is not installed' }, (t) => {
  const home = scratch(t)
  const codex = join(home, '.codex')
  mkdirSync(codex)
  const ESC = '\x1b'
  execFileSync('sqlite3', [
    join(codex, 'state_5.sqlite'),
    'create table threads (id text, rollout_path text, name text, title text, archived integer, source text, updated_at_ms integer);' +
      `insert into threads values ('a', '${join(codex, 'a.jsonl')}', 'Sync fix${ESC}]0;gone\x07${ESC}[2J', null, 0, '"cli"', 30);`,
  ])
  writeFileSync(
    join(codex, 'a.jsonl'),
    `${[
      said('Ship the fix', T0),
      started(T0 + 400),
      code(summary(`${ESC}[31mChecking`, `Checked${ESC}[0m`, 'the build\x07'), T0 + 1000),
      call('exec_command', { cmd: `printf '${ESC}[5mblink'` }, T0 + 2000),
    ].join('\n')}\n`,
  )
  // The whole way: the store and the log as Codex keeps them, to the rows a terminal is sent.
  const [band] = createFeed({ home, hosts: ['codex'] }).bands(T0 + 5000)
  assert.equal(band?.view.goal, 'Sync fix')
  assert.deepEqual(band?.box, CODEX_BOX)
  assert.equal(band?.view.current, 'Checking the build')
  assert.ok(band?.view.nowLine.startsWith("Running printf 'blink'"), band?.view.nowLine)
  for (const row of rowsOf(band, 100, false)) assert.doesNotMatch(row, /[\u0000-\u001f\u007f-\u009f]/)
  // With colour on, the band's own colours are the only escapes there are.
  for (const row of rowsOf(band, 100, true)) assert.doesNotMatch(row.replace(/\x1b\[[0-9;]*m/g, ''), /[\u0000-\u001f\u007f-\u009f]/)
  assert.doesNotMatch(JSON.stringify(band), /\\u00[01][0-9a-f]|\\u007f|\\u00[89][0-9a-f]/)
})
