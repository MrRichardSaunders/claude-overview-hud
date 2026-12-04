// One feed for every surface: the tasks running in the other tools on this
// machine, each already turned into a band. The docked window, the terminal
// readout and the snapshot all draw from this.

import { homedir } from 'node:os'
import { antigravitySessions } from './antigravity.mjs'
import { codexSessions, codexThreads } from './codex.mjs'
import { partsOf, plainSession, viewOf } from './view.mjs'

/** How often the tools' indexes are asked which tasks exist. The logs themselves are tailed every tick. */
const INDEX_EVERY_MS = 3000

/** @typedef {import('./view.mjs').Session} Session */

const said = new Set()

/**
 * What is read here are other tools' private files, which any update of theirs
 * can change. A reader that meets something it does not understand shows no
 * band, says so once, and leaves the other tool's band alone.
 *
 * @template T
 * @param {string} what
 * @param {() => T} read
 * @param {T} otherwise
 * @returns {T}
 */
export function quietly(what, read, otherwise) {
  try {
    return read()
  } catch (e) {
    const note = `ember-hud: ${what} could not be read (${e instanceof Error ? e.message : String(e)})`
    if (!said.has(note) && said.size < 20) {
      said.add(note)
      process.stderr.write(`${note}\n`)
    }
    return otherwise
  }
}

/**
 * @param {{ home?: string, hosts?: readonly string[] }} [opts]
 */
export function createFeed(opts = {}) {
  const home = opts.home ?? homedir()
  const hosts = opts.hosts ?? ['codex', 'antigravity']
  const readers = new Map()
  const kept = new Map()
  const motions = new Map()
  let indexedAt = -Infinity
  /** @type {ReturnType<typeof codexThreads>} */ let threads = []
  /** @type {Session[]} */ let antigravity = []

  /** Every task with something to show, the ones still running first. @returns {Session[]} */
  function sessions(/** @type {number} */ now) {
    if (now - indexedAt >= INDEX_EVERY_MS) {
      indexedAt = now
      if (hosts.includes('codex')) threads = quietly("Codex's threads", () => codexThreads(home), [])
      if (hosts.includes('antigravity')) antigravity = quietly("Antigravity's conversations", () => antigravitySessions(home, kept, now), [])
    }
    const codex = hosts.includes('codex') ? quietly("Codex's log", () => codexSessions(home, readers, threads), []) : []
    return order([...codex, ...antigravity])
  }

  return {
    sessions,
    /** The bands to draw at `now`. */
    bands(/** @type {number} */ now) {
      return bandsOf(sessions(now), now, motions)
    },
  }
}

/** Running before finished, and within each the most lately active first. */
export function order(/** @type {Session[]} */ list) {
  return [...list].sort((a, b) => Number(a.endedAt !== null) - Number(b.endedAt !== null) || b.updatedAt - a.updatedAt)
}

/**
 * @param {Session[]} list
 * @param {number} now
 * @param {Map<string, import('./view.mjs').Motion>} motions
 */
export function bandsOf(list, now, motions) {
  // What an agent wrote is made plain here, once, for every surface that draws it.
  const tasks = list.map(plainSession)
  const out = []
  for (const s of tasks) {
    const view = viewOf(s, now)
    if (view === null) continue
    const others = tasks.filter((o) => o !== s && o.host === s.host && o.endedAt === null && viewOf(o, now) !== null).length
    out.push({ host: s.host, apps: s.apps, box: s.box, id: s.id, view, parts: partsOf(s, view, now, motions, s.endedAt === null ? others : 0) })
  }
  for (const id of motions.keys()) if (!tasks.some((s) => s.id === id)) motions.delete(id)
  return out
}
