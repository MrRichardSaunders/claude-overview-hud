// The drawn parts of the band, for the surfaces that take an `Svg`: the ring,
// the wheel of steps and the digit tiles. Pure strings in, pure strings out,
// so every one of them can be rendered and looked at outside the engine.
//
// Two things a mod is not told shape this file:
//
// - Its width in pixels. So nothing here is as wide as the band: each drawing
//   has a size of its own, and the app's layout places them among native text.
// - Whether the app is light or dark. So each drawing carries both palettes
//   and lets `prefers-color-scheme` choose, unless a scheme is pinned.

export type Scheme = 'auto' | 'dark' | 'light'
export type Tone = 'working' | 'needs' | 'done'

type Palette = {
  fg: string
  fg2: string
  fg3: string
  track: string
  tile: string
  working: string
  needs: string
  done: string
  red: string
}

export const DARK: Palette = {
  fg: '#f6f0ea',
  fg2: '#cbc4bb',
  fg3: '#9a948d',
  track: 'rgba(246,240,234,.17)',
  tile: 'rgba(246,240,234,.08)',
  working: '#ff9f5a',
  needs: '#f5c451',
  done: '#7fd99a',
  red: '#ff6b5e',
}

export const LIGHT: Palette = {
  fg: '#141413',
  fg2: '#4b4845',
  fg3: '#6e6a65',
  track: 'rgba(20,20,19,.15)',
  tile: 'rgba(20,20,19,.07)',
  working: '#b84c16',
  needs: '#8f5f00',
  done: '#1c7c45',
  red: '#c0392b',
}

/** The tone a state carries, as the native parts of the band draw it. */
export function toneHex(tone: Tone, scheme: Scheme): string {
  return (scheme === 'light' ? LIGHT : DARK)[tone]
}

export function redHex(scheme: Scheme): string {
  return (scheme === 'light' ? LIGHT : DARK).red
}

const vars = (p: Palette, tone: Tone): string =>
  `--tone:${p[tone]};--fg:${p.fg};--fg2:${p.fg2};--fg3:${p.fg3};--track:${p.track};--tile:${p.tile};--red:${p.red}`

/** The palette as CSS variables: pinned, or both with the app's scheme choosing. */
function paint(scheme: Scheme, tone: Tone): string {
  if (scheme === 'dark') return `svg{${vars(DARK, tone)}}`
  if (scheme === 'light') return `svg{${vars(LIGHT, tone)}}`
  return `svg{${vars(DARK, tone)}}@media (prefers-color-scheme: light){svg{${vars(LIGHT, tone)}}}`
}

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif`
const EASE = 'cubic-bezier(.22,1,.36,1)'
/** How long a turn of the wheel, or of a digit, takes. */
export const TURN_MS = 700
const STILL = '@media (prefers-reduced-motion: reduce){*{animation:none!important}}'

/** Text for a drawing. What XML cannot carry is left out: one such character and the whole drawing is unreadable. */
const esc = (text: string): string =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udfff]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const num = (n: number): string => String(Math.round(n * 100) / 100)

// ---------------------------------------------------------------- text width
// An SVG cannot ask how wide its text is, so the wheel is sized from a table
// of the system face's advance widths, in ems: each glyph as a browser sets it
// in running text at regular weight, the face's own tracking included.

const WIDTHS: [number, string][] = [
  [0.26, 'jil|I'],
  [0.29, " .,:;·'"],
  [0.31, '/\\!'],
  [0.38, 'ft()[]{}'],
  [0.39, 'r'],
  [0.47, '1*-"'],
  [0.52, '?sx'],
  [0.56, 'Jzvyk_ac'],
  [0.58, 'LeFnu7h'],
  [0.61, 'oE2gqp'],
  [0.63, 'bd5T30+=~#$<>P'],
  [0.65, '69S8Y4RB'],
  [0.67, 'KZVAX'],
  [0.72, '&CD'],
  [0.74, 'UHNG'],
  [0.77, 'OQw'],
  [0.8, '…'],
  [0.87, '✓mM'],
  [0.92, '@%●○'],
  [0.96, 'W'],
]
const EM = new Map<string, number>()
for (const [w, chars] of WIDTHS) for (const c of chars) EM.set(c, w)

/** About how wide `text` draws at `size` px, a little over rather than under. */
export function textWidth(text: string, size: number, weight: 300 | 400 | 500 | 600 = 400): number {
  let ems = 0
  for (const c of text) ems += EM.get(c) ?? 0.6
  const heft = weight >= 600 ? 1.05 : weight >= 500 ? 1.03 : weight <= 300 ? 0.98 : 1
  return Math.ceil(ems * size * heft * 1.02)
}

// ----------------------------------------------------------------- the ring

export const RING = 76
const R = 33
const C = 2 * Math.PI * R
const MID = RING / 2

/** A stretch of the ring's track, `len` long, starting `turn` degrees round from three o'clock. */
const arc = (cls: string, len: number, turn: number, cap: string): string =>
  `<circle class="${cls}" cx="${MID}" cy="${MID}" r="${R}" fill="none" stroke-width="5.5" stroke-linecap="${cap}" ` +
  `stroke-dasharray="${num(len)} ${num(C - len)}" transform="rotate(${num(turn)} ${MID} ${MID})"/>`

/**
 * The plan as one ring: an arc to a step, read clockwise from the top, the
 * step in hand part filled. Inside it a thin ring for the context window,
 * which only takes the alert colour when it is nearly full.
 */
export function ringSvg(a: {
  total: number
  done: number
  /** How far the step in hand is, 0 to 1. */
  partial: number
  tone: Tone
  scheme: Scheme
  /** Context used, 0 to 100, or null where it is not known. */
  context: number | null
  isCritical: boolean
  centre: { top: string; bottom: string } | 'check'
}): string {
  const total = Math.max(1, Math.floor(a.total))
  const done = Math.max(0, Math.min(total, Math.floor(a.done)))
  const partial = done >= total ? 0 : Math.max(0, Math.min(1, a.partial))
  const mid = MID
  const parts: string[] = []

  if (total <= 24) {
    // Round ends need room: past eight steps the arcs square off and close up.
    const round = total <= 8
    const gap = total === 1 ? 0 : round ? 14 : Math.min(6, (360 / total) * 0.3)
    const len = (C * (360 / total - gap)) / 360
    const cap = round && total > 1 ? 'round' : 'butt'
    for (let i = 0; i < total; i++) {
      const turn = -90 + (i * 360) / total + gap / 2
      parts.push(arc('k', len, turn, cap))
      // To the whole pixel, so the drawing only changes when the eye could tell.
      const filled = i < done ? len : i === done ? Math.round(len * partial) : 0
      if (filled > 0) parts.push(arc('t', filled, turn, cap))
    }
  } else {
    // More steps than a ring can part: one track, filled by the fraction done.
    parts.push(arc('k', C, -90, 'butt'))
    const filled = Math.round(C * ((done + partial) / total))
    if (filled > 0) parts.push(arc('t', filled, -90, 'butt'))
  }

  const RI = 25
  const CI = 2 * Math.PI * RI
  parts.push(`<circle class="k" cx="${mid}" cy="${mid}" r="${RI}" fill="none" stroke-width="1.6"/>`)
  if (a.context !== null) {
    const used = Math.round(CI * (Math.max(0, Math.min(100, a.context)) / 100))
    if (used > 0) {
      parts.push(
        `<circle class="${a.isCritical ? 'r' : 'c'}" cx="${mid}" cy="${mid}" r="${RI}" fill="none" stroke-linecap="round" ` +
          `stroke-width="${a.isCritical ? 2.4 : 1.6}" stroke-dasharray="${used} ${num(CI - used)}" transform="rotate(-90 ${mid} ${mid})"/>`,
      )
    }
  }

  if (a.centre === 'check') {
    parts.push(
      `<path class="t" d="M29.5 38.6l5.6 5.6 11.4-12.8" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
  } else {
    const big = a.centre.top.length > 2 ? 19 : 25
    parts.push(
      `<text class="tf" x="${mid}" y="${mid - 3.5}" font-size="${big}" font-weight="300" text-anchor="middle" dominant-baseline="central">${esc(a.centre.top)}</text>`,
      `<text class="n" x="${mid}" y="${mid + 14}" font-size="11" text-anchor="middle" dominant-baseline="central">${esc(a.centre.bottom)}</text>`,
    )
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${RING}" height="${RING}" viewBox="0 0 ${RING} ${RING}">` +
    `<style>${paint(a.scheme, a.tone)}text{font-family:${FONT};font-variant-numeric:tabular-nums}` +
    `.k{stroke:var(--track)}.t{stroke:var(--tone)}.tf{fill:var(--tone)}.c{stroke:var(--fg3)}.r{stroke:var(--red)}.n{fill:var(--fg2)}</style>` +
    parts.join('') +
    `</svg>`
  )
}

/** One lap of the comet. */
export const ORBIT_MS = 2800

/**
 * For a task with no plan to count the steps of: a comet on the ring's track,
 * a faint tail behind a short bright head. It is drawn still, on a box the
 * ring's size. The surface lays it over the ring and turns it there, once
 * every `ORBIT_MS`: turning a picture costs a surface nothing, where a picture
 * that moves within itself is drawn again for every frame.
 */
export function orbitSvg(a: { tone: Tone; scheme: Scheme }): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${RING}" height="${RING}" viewBox="0 0 ${RING} ${RING}">` +
    `<style>${paint(a.scheme, a.tone)}.t{stroke:var(--tone)}</style>` +
    `<g opacity=".3">${arc('t', C * 0.34, -90, 'round')}</g>${arc('t', C * 0.12, -90 + 0.22 * 360, 'round')}` +
    `</svg>`
  )
}

// ---------------------------------------------------------------- the wheel

export const WHEEL_H = 64
const MARK = 23 // where a step's name starts, past its mark

/** The width a wheel needs so that no name of this plan is cut. */
export function wheelWidth(names: readonly string[], most = 300): number {
  let widest = 0
  for (const n of names) widest = Math.max(widest, textWidth(n, 13.5, 500))
  // Past the name, the stretch where the wheel fades out at its edge.
  return Math.max(120, Math.min(most, MARK + widest + 16))
}

/**
 * The steps, turning: the one in hand in the middle, the one before and the
 * one after foreshortened either side of it, as the face of a drum is.
 *
 * A drawing is replaced whole when it changes, so a turn cannot be a
 * transition between two of them. The drawing that follows a change carries
 * the turn itself, started `sinceMs` in: replaced mid-turn, the next one
 * picks the motion up where this one left it.
 */
export function wheelSvg(a: {
  width: number
  prev: string | null
  current: string
  next: string | null
  tone: Tone
  scheme: Scheme
  /** The step that just left the middle, and how long ago the wheel turned. */
  turn: { sinceMs: number; isBack: boolean } | null
}): string {
  const W = Math.max(60, Math.round(a.width))
  const check = (y: number): string =>
    `<path class="t" d="M${3.4} ${y + 0.4}l2.3 2.3 4.9-5.4" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/>`
  const side = (name: string | null, y: number, isBefore: boolean): string => {
    if (name === null) return ''
    const edge = isBefore ? y + 10 : y - 10
    return (
      `<g transform="translate(0 ${edge}) scale(1 .8) translate(0 ${-edge})">` +
      (isBefore ? check(y) : `<circle class="h" cx="7" cy="${y}" r="2.75" fill="none" stroke-width="1.5"/>`) +
      `<text class="s" x="${MARK}" y="${y}" font-size="12.5" dominant-baseline="central">${esc(name)}</text></g>`
    )
  }
  const middle =
    `<g class="now"><circle class="halo" cx="7" cy="32" r="6.5"/><circle class="tf" cx="7" cy="32" r="3.5"/>` +
    `<text class="p" x="${MARK}" y="32" font-size="13.5" font-weight="500" dominant-baseline="central">${esc(a.current)}</text></g>`

  const turning = a.turn !== null && a.turn.sinceMs >= 0 && a.turn.sinceMs < TURN_MS
  const from = a.turn !== null && a.turn.isBack ? -20 : 20
  const motion = turning
    ? `@keyframes turn{from{transform:translateY(${from}px)}to{transform:none}}` +
      `@keyframes rise{from{opacity:.6}to{opacity:1}}` +
      `.list{animation:turn ${TURN_MS}ms ${EASE} both;animation-delay:-${Math.round(a.turn?.sinceMs ?? 0)}ms}` +
      `.now{animation:rise ${TURN_MS}ms ease both;animation-delay:-${Math.round(a.turn?.sinceMs ?? 0)}ms}` +
      STILL
    : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${WHEEL_H}" viewBox="0 0 ${W} ${WHEEL_H}">` +
    `<style>${paint(a.scheme, a.tone)}text{font-family:${FONT}}` +
    `.t{stroke:var(--tone)}.tf{fill:var(--tone)}.halo{fill:var(--tone);opacity:.24}.h{stroke:var(--fg3)}.p{fill:var(--fg)}.s{fill:var(--fg2)}${motion}</style>` +
    `<defs>` +
    `<linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".3"/><stop offset=".34" stop-color="#fff"/>` +
    `<stop offset=".66" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity=".3"/></linearGradient>` +
    `<linearGradient id="e" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff"/><stop offset="${num(1 - 14 / W)}" stop-color="#fff"/>` +
    `<stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
    `<mask id="mv"><rect width="${W}" height="${WHEEL_H}" fill="url(#v)"/></mask>` +
    `<mask id="me"><rect width="${W}" height="${WHEEL_H}" fill="url(#e)"/></mask>` +
    `</defs>` +
    `<g mask="url(#me)"><g mask="url(#mv)"><g class="list">` +
    side(a.prev, 10, true) +
    middle +
    side(a.next, 54, false) +
    `</g></g></g></svg>`
  )
}

// ---------------------------------------------------------------- the tiles

export const TILES_W = 52
export const TILES_H = 30

/**
 * A number on two tiles whose digits roll to the next value, as the wheel
 * turns: the drawing after a change carries the roll, `sinceMs` in.
 */
export function tilesSvg(a: {
  value: number
  /** What the tiles read before, or null where nothing is known to have changed. */
  from: number | null
  sinceMs: number
  tone: Tone
  scheme: Scheme
}): string {
  const clamp = (n: number): number => Math.max(0, Math.min(99, Math.round(n)))
  const value = clamp(a.value)
  const from = a.from === null ? null : clamp(a.from)
  const rolling = from !== null && from !== value && a.sinceMs >= 0 && a.sinceMs < TURN_MS
  const digits = (n: number): [number, number] => [Math.floor(n / 10), n % 10]
  const now = digits(value)
  const was = from === null ? now : digits(from)
  // Counting down, the next digit comes up from below; counting up, from above.
  const dir = from !== null && value > from ? -1 : 1
  const glyph = (d: number, isLead: boolean, total: number, dy: number): string =>
    `<text class="d" x="12" y="${15 + dy}" font-size="22" font-weight="300" text-anchor="middle" dominant-baseline="central"` +
    `${isLead && total < 10 ? ' opacity=".38"' : ''}>${d}</text>`

  const tile = (i: 0 | 1): string => {
    const x = i * 28
    const moved = rolling && was[i] !== now[i]
    const inner = moved
      ? `<g class="roll">${glyph(was[i], i === 0, from ?? value, 0)}${glyph(now[i], i === 0, value, 30 * dir)}</g>`
      : glyph(now[i], i === 0, value, 0)
    return (
      `<g transform="translate(${x} 0)"><rect class="b" width="24" height="30" rx="7"/>` +
      `<g clip-path="url(#c)">${inner}</g></g>`
    )
  }
  const motion = rolling
    ? `@keyframes roll{from{transform:none}to{transform:translateY(${-30 * dir}px)}}` +
      `.roll{animation:roll ${TURN_MS}ms ${EASE} both;animation-delay:-${Math.round(a.sinceMs)}ms}` +
      STILL
    : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${TILES_W}" height="${TILES_H}" viewBox="0 0 ${TILES_W} ${TILES_H}">` +
    `<style>${paint(a.scheme, a.tone)}text{font-family:${FONT};font-variant-numeric:tabular-nums}.b{fill:var(--tile)}.d{fill:var(--tone)}${motion}</style>` +
    `<defs><clipPath id="c"><rect width="24" height="30" rx="7"/></clipPath></defs>` +
    tile(0) +
    tile(1) +
    `</svg>`
  )
}

// ----------------------------------------------------------------- the rule

export const RULE_H = 44

/** The hairline between two columns of the board. */
export function ruleSvg(scheme: Scheme): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="${RULE_H}" viewBox="0 0 1 ${RULE_H}">` +
    `<style>${paint(scheme, 'working')}.k{fill:var(--track)}</style><rect class="k" width="1" height="${RULE_H}"/></svg>`
  )
}
