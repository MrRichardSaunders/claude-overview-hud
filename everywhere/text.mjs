// The band as three lines of text, for a terminal: beside a CLI agent in a
// split pane, or anywhere a window cannot be docked.

import { clipCells } from '../hooks/model.ts'

const TONE = /** @type {Record<string, number>} */ ({ working: 215, needs: 221, done: 114 })

/**
 * @param {ReturnType<typeof import('./feed.mjs').bandsOf>[number]} band
 * @param {number} columns
 * @param {boolean} hasColour
 * @returns {string[]}
 */
export function rowsOf(band, columns, hasColour) {
  const v = band.view
  const p = band.parts
  const width = Math.max(24, columns)
  const paint = (/** @type {string} */ text, /** @type {string} */ code) => (hasColour && text !== '' ? `\x1b[${code}m${text}\x1b[0m` : text)
  const tone = (/** @type {string} */ text) => paint(text, `38;5;${TONE[p.tone] ?? TONE.working}`)
  const dim = (/** @type {string} */ text) => paint(text, '2')
  const bold = (/** @type {string} */ text) => paint(text, '1')

  const mark = v.mode === 'done' ? '✓' : v.mode === 'needs-you' ? '◑' : '◐'
  const meta = p.alert === null ? p.meta : `${p.alert} · ${p.meta}`
  const room = width - 2
  const hasMeta = room - meta.length - 2 >= 16
  const goal = clipCells(v.goal, hasMeta ? room - meta.length - 2 : room)
  const gap = hasMeta ? ' '.repeat(Math.max(2, room - goal.length - meta.length)) : ''
  const first = `${tone(mark)} ${bold(goal)}${hasMeta ? gap + dim(meta) : ''}`

  const inner = width - 4
  const step = clipCells(v.current, Math.max(8, Math.min(inner, Math.floor(inner * 0.5))))
  const left = inner - step.length - 3
  const second = `  ${tone('●')} ${step}${left >= 8 ? dim(` · ${clipCells(v.nowLine, left)}`) : ''}`

  const facts = []
  if (v.next !== null) facts.push(`then ${v.next}`)
  else if (v.prev !== null) facts.push(`after ${v.prev}`)
  if (v.tiles !== null) facts.push(`${v.tiles.value} ${v.tiles.unit} ${v.tiles.label}`)
  facts.push(`${v.readyLabel} ${v.ready}`)
  const third = `    ${dim(clipCells(facts.join(' · '), inner))}`
  return [first, second, third]
}
