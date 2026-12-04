// Antigravity, read from outside. It keeps an index of its conversations in
// one SQLite store and each conversation's steps in a store of its own. Both
// are read as they stand and never written to.
//
// The index gives a conversation's title, whether its agent is running, and
// when the person last spoke. The steps give the titles of the tasks the agent
// started along the way. Where the agent keeps a `task.md` checklist for the
// conversation, that is the plan.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { currentOf } from '../hooks/model.ts'
import { rows } from './sqlite.mjs'

/** The agent manager and the editor: one conversation store behind both. */
export const ANTIGRAVITY_APPS = ['com.google.antigravity', 'com.google.antigravity-ide']

/** Its text box is the same in both. @type {import('./codex.mjs').TextBox} */
export const ANTIGRAVITY_BOX = { marks: ['surface-composer'], radius: 16, lift: 110 }

const IDLE = 'CASCADE_RUN_STATUS_IDLE'
/** A conversation idle for longer than this has nothing left to show. */
const STALE_MS = 15 * 60_000

/** A time as the index writes it (`2026-12-03 18:19:00.23931+00:00`), in ms; 0 where it cannot be read. */
export function stamp(/** @type {unknown} */ text) {
  if (typeof text !== 'string') return 0
  const iso = text.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')
  return Date.parse(iso) || 0
}

// ------------------------------------------------------------ a task's record

/**
 * A step that starts a task carries a small protobuf record. Its schema is
 * Antigravity's own and is not published, so this reads only the two fields
 * the band needs, by their numbers: the title (7) and when it began (8).
 * A record without a title gives null, and the band simply shows less.
 *
 * @param {Uint8Array} buf
 * @returns {{ title: string, at: number } | null}
 */
export function taskRecord(buf) {
  /** @type {string | null} */ let title = null
  let at = 0
  let i = 0
  const varint = () => {
    let v = 0
    let shift = 0
    for (;;) {
      const b = buf[i++]
      if (b === undefined) throw new RangeError('cut short')
      v += (b & 0x7f) * 2 ** shift
      shift += 7
      if ((b & 0x80) === 0) return v
    }
  }
  try {
    while (i < buf.length) {
      const key = varint()
      const field = Math.floor(key / 8)
      const wire = key % 8
      if (wire === 0) {
        varint()
      } else if (wire === 1) {
        i += 8
      } else if (wire === 5) {
        i += 4
      } else if (wire === 2) {
        const len = varint()
        const chunk = buf.subarray(i, i + len)
        if (chunk.length !== len) return null
        i += len
        if (field === 7) title = new TextDecoder('utf-8', { fatal: true }).decode(chunk).trim()
        else if (field === 8 && chunk[0] === 0x08) {
          // A timestamp: field 1 is whole seconds.
          let s = 0
          let shift = 0
          for (let j = 1; j < chunk.length; j++) {
            const b = chunk[j] ?? 0
            s += (b & 0x7f) * 2 ** shift
            shift += 7
            if ((b & 0x80) === 0) break
          }
          at = s * 1000
        }
      } else {
        return null
      }
    }
  } catch {
    return null
  }
  return title === null || title === '' ? null : { title, at }
}

// ------------------------------------------------------------ a task.md plan

/**
 * The checklist Antigravity's agent keeps for a larger piece of work:
 * `[ ]` to do, `[/]` in hand, `[x]` done.
 *
 * @param {string} text
 * @returns {import('./codex.mjs').Step[] | null}
 */
export function stepsFromTaskMd(text) {
  /** @type {import('./codex.mjs').Step[]} */ const steps = []
  for (const line of text.split('\n')) {
    const m = /^\s*[-*]\s+\[([ xX/])\]\s+(.+?)\s*$/.exec(line)
    if (m === null) continue
    // Markdown's emphasis goes; an underscore inside a name (task_list.md) is part of the name.
    const content = (m[2] ?? '')
      .replace(/<!--.*?-->/g, '')
      .replace(/[*`]/g, '')
      .replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '')
      .trim()
    if (content === '') continue
    steps.push({ content, status: m[1] === '/' ? 'in_progress' : m[1] === ' ' ? 'pending' : 'completed' })
  }
  if (steps.length === 0) return null
  // One step is in hand at a time: where the agent marked none, it is the first still to do.
  if (!steps.some((s) => s.status === 'in_progress')) {
    const next = steps.find((s) => s.status === 'pending')
    if (next !== undefined) next.status = 'in_progress'
  }
  return steps
}

// ------------------------------------------------------------ conversations

/**
 * What is remembered of a conversation between readings, to time its steps.
 * @typedef {{ steps: import('./codex.mjs').Step[] | null, planStartedAt: number, stepStartedAt: number, durations: number[], startedAt: number }} Kept
 */

/**
 * Every Antigravity conversation with a turn worth showing.
 *
 * @param {string} home
 * @param {Map<string, Kept>} kept
 * @param {number} now
 */
export function antigravitySessions(home, kept, now) {
  const root = join(home, '.gemini', 'antigravity')
  const found = rows(
    join(root, 'conversation_summaries.db'),
    `select conversation_id as id, title, step_count as steps, status, not_fully_idle as busy, killed, ` +
      `last_modified_time as modified, last_user_input_time as asked, last_user_input_step_index as askedAt ` +
      `from conversation_summaries where nesting_depth = 0 order by last_modified_time desc limit 4`,
  )
  const out = []
  for (const r of found ?? []) {
    const id = typeof r.id === 'string' && /^[\w-]+$/.test(r.id) ? r.id : null
    if (id === null) continue
    const startedAt = stamp(r.asked)
    const modified = stamp(r.modified)
    if (startedAt === 0 || modified === 0) continue
    const isWorking = (typeof r.status === 'string' && r.status !== '' && r.status !== IDLE) || Number(r.busy) === 1
    // Long finished: not worth opening its steps for.
    if (!isWorking && now - modified > STALE_MS) continue
    const askedAt = Number.isInteger(r.askedAt) ? Number(r.askedAt) : -1

    /** @type {import('./codex.mjs').Headline[]} */ const trail = []
    const tasks = rows(
      join(root, 'conversations', `${id}.db`),
      `select hex(task_details) as d from steps where task_details is not null and idx > ${askedAt} order by idx`,
      { isImmutable: true },
    )
    for (const t of tasks ?? []) {
      const rec = typeof t.d === 'string' ? taskRecord(Buffer.from(t.d, 'hex')) : null
      if (rec !== null && trail.at(-1)?.text !== rec.title) trail.push({ text: rec.title, did: null, next: null, at: rec.at || modified })
    }

    /** @type {import('./codex.mjs').Step[] | null} */ let steps = null
    try {
      steps = stepsFromTaskMd(readFileSync(join(root, 'brain', id, 'task.md'), 'utf8'))
    } catch {
      steps = null
    }
    let k = kept.get(id)
    if (k === undefined || k.startedAt !== startedAt) {
      k = { steps: null, planStartedAt: 0, stepStartedAt: 0, durations: [], startedAt }
      kept.set(id, k)
    }
    if (steps !== null) {
      if (k.steps === null) {
        k.planStartedAt = startedAt
        k.stepStartedAt = Math.max(startedAt, Math.min(now, modified))
      } else {
        const was = currentOf(k.steps)
        if (currentOf(steps) !== was) {
          if (was >= 0 && steps[was]?.status === 'completed') k.durations.push(Math.max(0, now - k.stepStartedAt))
          k.stepStartedAt = now
        }
      }
    }
    k.steps = steps

    const since = Number.isInteger(r.steps) && askedAt >= 0 ? Math.max(0, Number(r.steps) - askedAt - 1) : null
    out.push({
      host: 'antigravity',
      label: 'Antigravity',
      apps: ANTIGRAVITY_APPS,
      box: ANTIGRAVITY_BOX,
      id: `antigravity:${id}`,
      goal: typeof r.title === 'string' && r.title.trim() !== '' ? r.title.trim() : 'Antigravity task',
      /** @type {string | null} */ ask: null,
      steps,
      planStartedAt: k.planStartedAt,
      stepStartedAt: k.stepStartedAt,
      durations: k.durations,
      trail,
      /** @type {string | null} */ nowLine: null,
      startedAt,
      endedAt: isWorking ? null : Math.max(startedAt, modified),
      wasAborted: Number(r.killed) === 1,
      /** @type {string | null} */ asked: null,
      /** @type {number | null} */ context: null,
      /** @type {string[]} */ counts: [],
      stepsSoFar: since,
      updatedAt: modified,
    })
  }
  for (const id of kept.keys()) if (!out.some((s) => s.id === `antigravity:${id}`)) kept.delete(id)
  return out
}
