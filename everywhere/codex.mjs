// Codex, read from outside. Codex keeps each thread as an append-only log (a
// "rollout") and an index of its threads in SQLite. Nothing here writes to
// either or asks Codex anything: the band is drawn from what is already on disk.
//
// What the log gives: when a turn starts and ends, the tokens in the context
// window, every tool call, and the short running summary the agent writes for
// the app's own status line. Where the agent keeps a plan, that is here too.

import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { currentOf, goalFromPrompt, nowText } from '../hooks/model.ts'
import { rows } from './sqlite.mjs'

/** The app whose windows a Codex thread belongs to (the ChatGPT desktop app is Codex). */
export const CODEX_APPS = ['com.openai.codex']

/**
 * An app's text box, for a window that sits the band on it: the class names that mark the box
 * in the app's accessibility tree, how round its corners are, and how far above the window's
 * bottom edge its top usually is. In points. These are read off the app as it is today, and a
 * new version of it may want new ones.
 * @typedef {{ marks: string[], radius: number, lift: number }} TextBox
 */

/** @type {TextBox} */
export const CODEX_BOX = { marks: ['ComposerLayoutBody'], radius: 18, lift: 114 }

// ------------------------------------------------------------ one turn's reading

/**
 * @typedef {{ content: string, status: 'pending' | 'in_progress' | 'completed' }} Step
 * @typedef {{ text: string, did: string | null, next: string | null, at: number }} Headline
 * @typedef {ReturnType<typeof emptyTurn>} Turn
 * @typedef {ReturnType<typeof emptyLog>} Log
 */

export function emptyTurn() {
  return {
    startedAt: 0,
    /** @type {number | null} */ endedAt: null,
    wasAborted: false,
    /** What the agent asked the person, while it waits for the answer. @type {string | null} */
    asked: null,
    /** @type {string | null} */ prompt: null,
    /** The agent's own headlines, oldest first. @type {Headline[]} */
    trail: [],
    /** @type {Step[] | null} */ steps: null,
    planStartedAt: 0,
    stepStartedAt: 0,
    /** @type {number[]} */ durations: [],
    /** @type {string | null} */ nowLine: null,
    commands: 0,
    edits: 0,
    agents: 0,
  }
}

export function emptyLog() {
  return {
    turn: emptyTurn(),
    /** @type {{ text: string, at: number } | null} */ lastPrompt: null,
    /** Tokens in the context window after the last model call. @type {number | null} */
    tokens: null,
    /** @type {number | null} */ window: null,
    /** When the first record read was written, and the last. */
    firstAt: 0,
    lastAt: 0,
  }
}

// ------------------------------------------------- the agent's running summary

/**
 * Codex's agent keeps the app's status line current with a few labels. Three
 * of them read as a verb now, the same verb done, and what it is about
 * ("Checking", "Checked", "the build"): one headline in two tenses. Two full
 * phrases read as what is in hand and what follows it.
 *
 * @param {readonly string[]} labels
 * @returns {{ text: string, did: string | null, next: string | null } | null}
 */
export function headline(labels) {
  const l = labels.map((s) => s.trim()).filter((s) => s !== '')
  const first = l[0]
  if (first === undefined) return null
  const isWord = (/** @type {string | undefined} */ s) => s !== undefined && /^\S+$/.test(s)
  if (l.length >= 3 && isWord(l[0]) && isWord(l[1])) {
    const about = l.slice(2).join(' ')
    return { text: `${l[0]} ${about}`, did: `${l[1]} ${about}`, next: null }
  }
  return { text: first, did: null, next: l[1] ?? null }
}

const TEXT = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`]*)`/y

/** The string literal at `from`, and where it ends; null where there is none. */
function literal(/** @type {string} */ src, /** @type {number} */ from) {
  TEXT.lastIndex = from
  const m = TEXT.exec(src)
  if (m === null) return null
  let text = m[2] ?? m[3] ?? ''
  if (m[1] !== undefined) {
    try {
      text = JSON.parse(`"${m[1]}"`)
    } catch {
      text = m[1]
    }
  } else {
    text = text.replace(/\\(.)/g, '$1')
  }
  return { text, end: TEXT.lastIndex }
}

/** The source of an array literal that opens just before `from`, to its closing bracket. */
function arrayBody(/** @type {string} */ src, /** @type {number} */ from) {
  let depth = 1
  let i = from
  while (i < src.length && i - from < 40_000) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const lit = literal(src, i)
      if (lit === null) break
      i = lit.end
      continue
    }
    if (c === '[') depth += 1
    else if (c === ']' && --depth === 0) return src.slice(from, i)
    i += 1
  }
  return src.slice(from, i)
}

/** The string a key holds in a piece of source, such as `cmd: "npm test"`. */
function valueOf(/** @type {string} */ src, /** @type {string} */ key) {
  const m = new RegExp(`["']?\\b${key}["']?\\s*:\\s*`).exec(src)
  if (m === null) return null
  return literal(src, m.index + m[0].length)?.text ?? null
}

/** The labels of a running-summary call, read out of the code that makes it. */
export function labelsIn(/** @type {string} */ src) {
  const open = /\blabels["']?\s*:\s*\[/.exec(src)
  if (open === null) return []
  const body = arrayBody(src, open.index + open[0].length)
  /** @type {string[]} */ const out = []
  let i = 0
  while (i < body.length && out.length < 8) {
    const c = body[i]
    if (c === '"' || c === "'" || c === '`') {
      const lit = literal(body, i)
      if (lit === null) break
      out.push(lit.text)
      i = lit.end
    } else {
      i += 1
    }
  }
  return out
}

/** @returns {Step[] | null} */
function stepsOf(/** @type {unknown} */ plan) {
  if (!Array.isArray(plan)) return null
  /** @type {Step[]} */ const steps = []
  for (const p of plan) {
    const content = typeof p?.step === 'string' ? p.step.trim() : ''
    if (content === '') continue
    steps.push({ content, status: p.status === 'completed' || p.status === 'in_progress' ? p.status : 'pending' })
  }
  return steps.length > 0 ? steps : null
}

/** The steps of a plan call, read out of the code that makes it. */
export function planIn(/** @type {string} */ src) {
  const open = /\bplan["']?\s*:\s*\[/.exec(src)
  if (open === null) return null
  const body = arrayBody(src, open.index + open[0].length)
  const items = []
  for (const m of body.matchAll(/\{[^{}]*\}/g)) items.push({ step: valueOf(m[0], 'step'), status: valueOf(m[0], 'status') })
  return stepsOf(items)
}

// ------------------------------------------------------------ what it is doing

const CALLS = /** @type {Record<string, string>} */ ({
  wait: 'Waiting on a command',
  wait_agent: 'Waiting on a sub-agent',
  spawn_agent: 'Starting a sub-agent',
  send_message: 'Briefing a sub-agent',
  followup_task: 'Handing on more work',
  list_agents: 'Checking on sub-agents',
  sleep: 'Pausing',
  js: 'Running a script',
  write_stdin: 'Working in a terminal',
  view_image: 'Looking at an image',
  apply_patch: 'Editing files',
  web__run: 'Searching the web',
  send_message_to_user_async: 'Writing to you',
})

/** Cut to `most` characters, never through the middle of one. */
function clip(/** @type {string} */ text, most = 48) {
  const all = Array.from(text)
  return all.length > most ? `${all.slice(0, most - 1).join('').trimEnd()}…` : text
}

/** The tools that run a command line, under the names Codex has given them. */
const SHELLS = new Set(['exec_command', 'shell', 'shell_command'])

/** A command being run, said by its first line; plainly so where the command is not known. */
const running = (/** @type {string | null} */ cmd) =>
  clip(nowText('Bash', { command: (cmd ?? '').split('\n').find((l) => l.trim() !== '')?.trim() ?? '' }))

/**
 * The command line in a shell call's arguments: `cmd` or `command`, as text or
 * as the words of a command, with the shell that carries it left out.
 *
 * @param {any} args
 * @returns {string | null}
 */
export function commandIn(args) {
  const c = args?.cmd ?? args?.command
  if (typeof c === 'string') return c
  if (!Array.isArray(c) || c.length === 0 || !c.every((w) => typeof w === 'string')) return null
  /** @type {string[]} */ const words = c
  const [shell = '', flag = '', line] = words
  // ["bash", "-lc", "npm test"]: the shell is not the command. (["grep", "-c", ...] is one.)
  return line !== undefined && /(^|\/)(ba|z|da|k|fi)?sh$/.test(shell) && /^-[a-z]*c$/.test(flag) ? line : words.join(' ')
}

/** A tool call in plain words; `rest` is the source that follows its opening bracket. */
export function doing(/** @type {string} */ name, rest = '') {
  if (name === 'exec_command') return running(valueOf(rest.slice(0, 600), 'cmd'))
  const known = CALLS[name]
  if (known !== undefined) return known
  if (name.startsWith('mcp__')) {
    // mcp__server__tool, the tool sometimes carrying an id of its own.
    const words = (name.split('__')[2] ?? '').split('_').filter((w) => w !== '' && !/^[0-9a-f]{8,}$/.test(w))
    return words.length === 0 ? 'Using a connector' : `Using ${words.slice(0, 3).join(' ')}`
  }
  return null
}

function setPlan(/** @type {Turn} */ t, /** @type {Step[]} */ steps, /** @type {number} */ at) {
  const before = t.steps
  if (before === null) {
    t.planStartedAt = at
    t.stepStartedAt = at
  } else {
    const was = currentOf(before)
    if (currentOf(steps) !== was) {
      if (was >= 0 && steps[was]?.status === 'completed') t.durations.push(Math.max(0, at - t.stepStartedAt))
      t.stepStartedAt = at
    }
  }
  t.steps = steps
}

const TOOL = /\btools\.([A-Za-z_]\w*)\s*\(/g

/** Codex's agent calls its tools from code. Read one piece of that code. */
export function noteCode(/** @type {Turn} */ t, /** @type {string} */ src, /** @type {number} */ at) {
  /** @type {string | null} */ let now = null
  for (const m of src.matchAll(TOOL)) {
    const name = m[1] ?? ''
    const from = (m.index ?? 0) + m[0].length
    if (name.endsWith('update_running_summary')) {
      const h = headline(labelsIn(src.slice(from, from + 4000)))
      if (h !== null && t.trail.at(-1)?.text !== h.text) t.trail.push({ ...h, at })
      continue
    }
    if (name === 'update_plan') {
      const steps = planIn(src.slice(from))
      if (steps !== null) setPlan(t, steps, at)
      continue
    }
    if (name === 'exec_command') t.commands += 1
    else if (name === 'apply_patch') t.edits += 1
    now = doing(name, src.slice(from, from + 600)) ?? now
  }
  if (now !== null) t.nowLine = now
}

// ------------------------------------------------------------ folding the log

const HEAD = /"type":"(\w+)","payload":\{"type":"(\w+)"/
const STAMP = /^\{"timestamp":"([^"]+)"/
const ITEM = /"item":\{"type":"(\w+)"/
const NAME = /"name":"([\w.-]+)"/
/** A line longer than this is a tool's output or an image, never a record read here. */
const MOST = 4 << 20

function parsed(/** @type {string} */ line) {
  if (line.length > MOST) return null
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/** The arguments of a plain tool call, which Codex writes as JSON inside a string. */
function argsOf(/** @type {any} */ record) {
  const text = record?.payload?.arguments
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** As much of a line as is looked at to tell what kind of record it is. */
const HEAD_LEN = 480

/**
 * Take one line of a rollout into the reading.
 *
 * @param {Log} log
 * @param {string} line
 * @returns {Log}
 */
export function fold(log, line) {
  return note(log, line.slice(0, HEAD_LEN), () => parsed(line))
}

/**
 * Take one record into the reading. Records are told apart by `head`, the
 * start of their line, so the long ones (a tool's output, an image) are never
 * made into text, let alone parsed. `whole` gives the few that are read in
 * full: the record parsed, or null where it cannot be.
 *
 * @param {Log} log
 * @param {string} head
 * @param {() => any} whole
 * @returns {Log}
 */
function note(log, head, whole) {
  const m = HEAD.exec(head)
  if (m === null) return log
  const at = Date.parse(STAMP.exec(head)?.[1] ?? '') || log.lastAt
  log.lastAt = at
  if (log.firstAt === 0) log.firstAt = at
  const kind = m[1]
  const sub = m[2]
  const t = log.turn

  if (kind === 'event_msg') {
    if (sub === 'task_started') {
      const window = whole()?.payload?.model_context_window
      if (typeof window === 'number') log.window = window
      const p = log.lastPrompt
      log.turn = { ...emptyTurn(), startedAt: at, prompt: p !== null && Math.abs(at - p.at) < 5000 ? p.text : null }
    } else if (sub === 'task_complete' || sub === 'turn_aborted') {
      t.endedAt = at
      t.wasAborted = sub === 'turn_aborted'
      t.asked = null
    } else if (sub === 'token_count') {
      const info = whole()?.payload?.info
      if (typeof info?.last_token_usage?.total_tokens === 'number') log.tokens = info.last_token_usage.total_tokens
      if (typeof info?.model_context_window === 'number') log.window = info.model_context_window
    } else if (sub === 'item_completed' && ITEM.exec(head)?.[1] === 'UserMessage') {
      const c = whole()?.payload?.item?.content
      const text = (Array.isArray(c) ? c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join(' ') : typeof c === 'string' ? c : '').trim()
      if (text !== '') {
        log.lastPrompt = { text, at }
        if (t.endedAt === null) {
          if (t.prompt === null) t.prompt = text
          t.asked = null
        }
      }
    }
    return log
  }

  if (kind !== 'response_item' || t.endedAt !== null) return log
  if (sub === 'custom_tool_call') {
    const src = whole()?.payload?.input
    if (typeof src === 'string') noteCode(t, src, at)
  } else if (sub === 'function_call') {
    const name = NAME.exec(head)?.[1] ?? ''
    if (name === 'update_plan') {
      const steps = stepsOf(argsOf(whole())?.plan)
      if (steps !== null) setPlan(t, steps, at)
    } else if (name === 'request_user_input' || name === 'request_user_input_async') {
      t.asked = 'an answer'
    } else if (SHELLS.has(name)) {
      // A command line is short, so this record is read in full to say which command.
      t.commands += 1
      t.nowLine = running(commandIn(argsOf(whole())))
    } else {
      if (name === 'spawn_agent') t.agents += 1
      else if (name === 'apply_patch') t.edits += 1
      t.nowLine = doing(name) ?? t.nowLine
    }
  } else if (sub === 'reasoning') {
    t.nowLine = 'Thinking'
  } else if (sub === 'message' && head.includes('"role":"assistant"')) {
    t.nowLine = 'Writing'
  }
  return log
}

// ------------------------------------------------------------ tailing a rollout

const NEWLINE = 0x0a
const START = '"payload":{"type":"task_started"'
const EMPTY = Buffer.alloc(0)
/** How much of a rollout is held at once: however long a turn runs, it is never read whole. */
export const PIECE = 4 << 20
/** How far back from the end of the file the start of the turn in hand is looked for. */
const LOOK_BACK = 64 << 20
/** The prompt that began a turn is written a little before the turn's own record. */
const LEAD = 262_144
/** @type {Buffer | null} */ let scratch = null
/**
 * Room for one piece of a rollout, shared by every reader: reads are made one
 * at a time, and each piece is done with before the next is asked for.
 */
const pieceRoom = () => (scratch ??= Buffer.allocUnsafe(PIECE + START.length))

/**
 * The bytes of a file from `from` up to `to`, read into `room` where one is
 * given. The caller must be done with them before the same room is read into
 * again.
 *
 * @param {string} path
 * @param {number} from
 * @param {number} to
 * @param {Buffer} [room]
 */
function bytes(path, from, to, room) {
  const want = Math.max(0, to - from)
  const buf = room ?? Buffer.allocUnsafe(want)
  const most = Math.min(want, buf.length)
  const fd = openSync(path, 'r')
  try {
    let got = 0
    while (got < most) {
      const n = readSync(fd, buf, got, most - got, from + got)
      if (n <= 0) break
      got += n
    }
    return buf.subarray(0, got)
  } finally {
    closeSync(fd)
  }
}

/** One line of a rollout, still as bytes: only the records read in full are ever made into text. */
function record(/** @type {Log} */ log, /** @type {Buffer} */ line) {
  note(log, line.toString('utf8', 0, HEAD_LEN), () => (line.length > MOST ? null : parsed(line.toString('utf8'))))
}

/**
 * One rollout, followed as it grows. The first read finds the turn in hand
 * from the end of the file, however large the file is; each read after that
 * takes only what was appended. Either way the file is folded a piece at a
 * time, so what is held in memory does not grow with the log.
 */
export class Rollout {
  constructor(/** @type {string} */ path) {
    this.path = path
    this.offset = -1
    /** What follows the last whole line read: the start of a line still being written. */
    this.carry = EMPTY
    /** Inside a line too long to hold: `carry` is its head, and the rest of it is passed over. */
    this.isSkipping = false
    this.log = emptyLog()
    this.changedAt = 0
  }

  /** @returns {Log} */
  read() {
    let st
    try {
      st = statSync(this.path)
    } catch {
      return this.log
    }
    this.changedAt = st.mtimeMs
    if (this.offset < 0 || st.size < this.offset) this.attach(st.size)
    else this.follow(st.size)
    return this.log
  }

  /** Fold what lies between the last read and `size`. */
  follow(/** @type {number} */ size) {
    while (this.offset < size) {
      const piece = bytes(this.path, this.offset, Math.min(size, this.offset + PIECE), pieceRoom())
      if (piece.length === 0) break
      this.offset += piece.length
      this.take(piece)
    }
  }

  /** Fold every line that `buf` completes, and keep what follows the last of them for the next read. */
  take(/** @type {Buffer} */ buf) {
    let from = 0
    if (this.isSkipping || this.carry.length > 0) {
      // The line the last read left unfinished.
      const nl = buf.indexOf(NEWLINE)
      if (nl < 0) {
        if (!this.isSkipping) this.hold(Buffer.concat([this.carry, buf]))
        return
      }
      record(this.log, this.isSkipping ? this.carry : Buffer.concat([this.carry, buf.subarray(0, nl)]))
      this.carry = EMPTY
      this.isSkipping = false
      from = nl + 1
    }
    for (let nl = buf.indexOf(NEWLINE, from); nl >= 0; nl = buf.indexOf(NEWLINE, from)) {
      if (nl > from) record(this.log, buf.subarray(from, nl))
      from = nl + 1
    }
    this.hold(buf.subarray(from))
  }

  /** Keep the start of a line that is still being written. `tail` is copied: the piece it came in is used again. */
  hold(/** @type {Buffer} */ tail) {
    // A line this long is a tool's output or an image. Its head says which, and no more of it is kept.
    this.isSkipping = tail.length > MOST
    this.carry = Buffer.from(this.isSkipping ? tail.subarray(0, HEAD_LEN) : tail)
  }

  /** Where the turn in hand begins: its `task_started`, looked for from the end of the file backwards. */
  turnStart(/** @type {number} */ size) {
    const floor = Math.max(0, size - LOOK_BACK)
    let to = size
    while (to > floor) {
      const from = Math.max(floor, to - PIECE)
      // Each piece runs a little into the one after it, so a record across the join is still found.
      const at = bytes(this.path, from, Math.min(size, to + START.length), pieceRoom()).lastIndexOf(START)
      if (at >= 0) return { at: from + at, isFound: true }
      to = from
    }
    return { at: floor, isFound: false }
  }

  /** The start of the first whole line at or after `from`. */
  lineAfter(/** @type {number} */ from, /** @type {number} */ size) {
    let at = from
    while (at < size) {
      const piece = bytes(this.path, at, Math.min(size, at + 65_536))
      if (piece.length === 0) break
      const nl = piece.indexOf(NEWLINE)
      if (nl >= 0) return at + nl + 1
      at += piece.length
    }
    return size
  }

  attach(/** @type {number} */ size) {
    this.log = emptyLog()
    this.carry = EMPTY
    this.isSkipping = false
    const turn = this.turnStart(size)
    // Start a little before the turn does: the prompt that began it is there.
    const near = turn.isFound ? Math.max(0, turn.at - LEAD) : turn.at
    this.offset = near === 0 ? 0 : this.lineAfter(near, size)
    this.follow(size)
    if (!turn.isFound && this.log.turn.startedAt === 0 && this.log.lastAt > 0) {
      // A turn longer than the stretch read: its start is not known exactly.
      this.log.turn.startedAt = this.log.firstAt || this.log.lastAt
    }
    return this.log
  }
}

// ------------------------------------------------------------ finding threads

/**
 * The threads a person started, newest first, each with its rollout.
 *
 * @param {string} home
 * @returns {{ id: string, path: string, name: string | null, title: string | null }[]}
 */
export function codexThreads(home) {
  const root = join(home, '.codex')
  let stores = []
  try {
    stores = readdirSync(root).filter((f) => /^state_\d+\.sqlite$/.test(f))
  } catch {
    return []
  }
  stores.sort((a, b) => Number(/\d+/.exec(b)?.[0]) - Number(/\d+/.exec(a)?.[0]))
  const store = stores[0]
  if (store === undefined) return []
  const found = rows(
    join(root, store),
    `select id, rollout_path as path, name, substr(title, 1, 400) as title from threads ` +
      `where archived = 0 and source not like '{"subagent"%' order by updated_at_ms desc limit 6`,
  )
  /** @type {{ id: string, path: string, name: string | null, title: string | null }[]} */
  const out = []
  for (const r of found ?? []) {
    if (typeof r.id !== 'string' || typeof r.path !== 'string') continue
    out.push({
      id: r.id,
      path: r.path,
      name: typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : null,
      title: typeof r.title === 'string' && r.title.trim() !== '' ? r.title.trim() : null,
    })
  }
  return out
}

const plural = (/** @type {number} */ n, /** @type {string} */ one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * A thread and the reading of its log, as the band takes a task.
 *
 * @param {{ id: string, name: string | null, title: string | null }} thread
 * @param {Log} log
 * @param {number} changedAt
 */
export function codexSession(thread, log, changedAt) {
  const t = log.turn
  if (t.startedAt === 0) return null
  const ask = t.prompt === null ? null : goalFromPrompt(t.prompt)
  /** @type {string[]} */ const counts = []
  if (t.commands > 0) counts.push(plural(t.commands, 'command'))
  if (t.edits > 0) counts.push(plural(t.edits, 'edit'))
  if (t.agents > 0) counts.push(plural(t.agents, 'sub-agent'))
  return {
    host: 'codex',
    label: 'Codex',
    apps: CODEX_APPS,
    box: CODEX_BOX,
    id: `codex:${thread.id}`,
    // A thread's name is the one line that holds still across its turns.
    goal: thread.name ?? ask ?? (thread.title === null ? null : goalFromPrompt(thread.title)) ?? 'Codex task',
    /** What this turn was asked, where the thread's name already has the goal. */
    ask: thread.name === null ? null : ask,
    steps: t.steps,
    planStartedAt: t.planStartedAt,
    stepStartedAt: t.stepStartedAt,
    durations: t.durations,
    trail: t.trail,
    nowLine: t.nowLine,
    startedAt: t.startedAt,
    endedAt: t.endedAt,
    wasAborted: t.wasAborted,
    asked: t.asked,
    context: log.tokens !== null && log.window !== null && log.window > 0 ? Math.min(100, Math.round((log.tokens / log.window) * 100)) : null,
    counts,
    /** @type {number | null} */ stepsSoFar: null,
    updatedAt: Math.max(changedAt, log.lastAt),
  }
}

/**
 * Every Codex thread with a turn worth showing. `readers` is kept by the
 * caller between calls, so each rollout is tailed, not read again.
 *
 * @param {string} home
 * @param {Map<string, Rollout>} readers
 * @param {ReturnType<typeof codexThreads>} [threads]  a list the caller already has
 */
export function codexSessions(home, readers, threads = codexThreads(home)) {
  const out = []
  const live = new Set()
  for (const thread of threads) {
    live.add(thread.path)
    let reader = readers.get(thread.path)
    if (reader === undefined) {
      reader = new Rollout(thread.path)
      readers.set(thread.path, reader)
    }
    const session = codexSession(thread, reader.read(), reader.changedAt)
    if (session !== null) out.push(session)
  }
  for (const path of readers.keys()) if (!live.has(path)) readers.delete(path)
  return out
}
