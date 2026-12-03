import { expect, test } from 'claude-code/testing'

import { ORBIT_MS, RING, TILES_W, TURN_MS, orbitSvg, ringSvg, ruleSvg, textWidth, tilesSvg, wheelSvg, wheelWidth } from '../hooks/svg'

/** Every tag a drawing opens is closed, in order: a drawing that is not well formed draws nothing. */
function isWellFormed(svg: string): boolean {
  const open: string[] = []
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^<>]*?)(\/?)>/g)) {
    const [, closing, name, , selfClosing] = m
    if (name === undefined) return false
    if (closing === '/') {
      if (open.pop() !== name) return false
    } else if (selfClosing !== '/') open.push(name)
  }
  return open.length === 0
}

const ring = (extra: Partial<Parameters<typeof ringSvg>[0]> = {}) =>
  ringSvg({ total: 6, done: 2, partial: 0.45, tone: 'working', scheme: 'auto', context: 34, isCritical: false, centre: { top: '3', bottom: 'of 6' }, ...extra })
const wheel = (extra: Partial<Parameters<typeof wheelSvg>[0]> = {}) =>
  wheelSvg({ width: 220, prev: 'Sketch five directions', current: 'Build the task wheel', next: 'Fit every row to its cells', tone: 'working', scheme: 'auto', turn: null, ...extra })

test('every drawing is a whole document, far inside the size the app takes', () => {
  const drawings = [
    ring(),
    ring({ centre: 'check', tone: 'done', done: 6 }),
    wheel(),
    wheel({ turn: { sinceMs: 150, isBack: false } }),
    tilesSvg({ value: 7, from: null, sinceMs: 0, tone: 'working', scheme: 'auto' }),
    tilesSvg({ value: 7, from: 8, sinceMs: 100, tone: 'working', scheme: 'auto' }),
    ruleSvg('auto'),
  ]
  for (const d of drawings) {
    expect(d.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(d.endsWith('</svg>')).toBe(true)
    expect(isWellFormed(d)).toBe(true)
    expect(d.length).toBeLessThan(8_000)
    // Nothing in a drawing may run or reach out: the app strips both anyway.
    expect(d).not.toMatch(/<script|onload=|href=|url\(http/)
  }
  // The same reading always draws the same document, so an unchanged band is not redrawn.
  expect(ring()).toBe(ring())
  expect(wheel()).toBe(wheel())
})

test('both palettes travel with a drawing, unless one is pinned', () => {
  const auto = ring()
  expect(auto).toContain('--tone:#ff9f5a')
  expect(auto).toContain('@media (prefers-color-scheme: light){svg{--tone:#b84c16')
  const dark = ring({ scheme: 'dark' })
  expect(dark).toContain('--tone:#ff9f5a')
  expect(dark).not.toContain('prefers-color-scheme')
  const light = ring({ scheme: 'light' })
  expect(light).toContain('--tone:#b84c16')
  expect(light).not.toContain('#ff9f5a')
  // The tone follows the state: amber while it waits, green when it is done.
  expect(ring({ tone: 'needs' })).toContain('--tone:#f5c451')
  expect(ring({ tone: 'done' })).toContain('--tone:#7fd99a')
})

test('the ring: an arc to a step, however many steps there are', () => {
  const arcs = (svg: string, cls: string): number => svg.split(`class="${cls}" cx="38" cy="38" r="33"`).length - 1
  // Six steps: six tracks, two full arcs and the one in hand.
  expect(arcs(ring(), 'k')).toBe(6)
  expect(arcs(ring(), 't')).toBe(3)
  expect(arcs(ring({ done: 0, partial: 0 }), 't')).toBe(0)
  expect(arcs(ring({ done: 6, centre: 'check' }), 't')).toBe(6)
  for (const total of [1, 2, 8, 9, 24]) {
    const svg = ring({ total, done: 0, partial: 0.5, centre: { top: '1', bottom: `of ${total}` } })
    expect(arcs(svg, 'k')).toBe(total)
    expect(isWellFormed(svg)).toBe(true)
  }
  // Past what a ring can part, one track filled by the fraction done.
  expect(arcs(ring({ total: 40, done: 20, centre: { top: '21', bottom: 'of 40' } }), 'k')).toBe(1)
  // Round ends while there is room for them, square once the arcs close up.
  expect(ring({ total: 8 })).toContain('stroke-linecap="round" stroke-dasharray')
  expect(ring({ total: 9 })).toContain('stroke-linecap="butt"')
  // The step in hand moves a whole pixel at a time, so a second's progress alone redraws nothing.
  expect(ring({ partial: 0.45 })).toBe(ring({ partial: 0.452 }))
  // Context is the thin inner ring, and takes the alert colour only when it is nearly full.
  expect(ring()).toContain('class="c"')
  expect(ring({ context: 93, isCritical: true })).toContain('class="r"')
  expect(ring({ context: null })).not.toContain('class="c"')
  expect(ring()).toContain('>3</text>')
  expect(ring()).toContain('>of 6</text>')
  expect(ring().includes(`width="${RING}"`)).toBe(true)
})

test('the comet: a still drawing the size of the ring, for a surface to turn', () => {
  const comet = orbitSvg({ tone: 'working', scheme: 'dark' })
  expect(isWellFormed(comet)).toBe(true)
  expect(comet).toContain(`width="${RING}" height="${RING}" viewBox="0 0 ${RING} ${RING}"`)
  // A tail and a head, on the ring's own track.
  expect(comet.split('class="t" cx="38" cy="38" r="33"').length - 1).toBe(2)
  // It does not move within itself: a drawing that does is drawn again for every frame.
  expect(comet).not.toMatch(/animation|@keyframes/)
  expect(ring()).not.toMatch(/animation|@keyframes/)
  expect(ORBIT_MS).toBeGreaterThan(1000)
  // It carries the tone of the state, in the palette it is asked for.
  expect(comet).toContain('--tone:#ff9f5a')
  expect(orbitSvg({ tone: 'needs', scheme: 'light' })).toContain('--tone:#8f5f00')
  expect(orbitSvg({ tone: 'working', scheme: 'auto' })).toContain('prefers-color-scheme: light')
  expect(orbitSvg({ tone: 'working', scheme: 'dark' })).toBe(comet)
})

test('the wheel: three steps, and a turn that picks up where it left off', () => {
  const still = wheel()
  expect(still).toContain('>Sketch five directions</text>')
  expect(still).toContain('>Build the task wheel</text>')
  expect(still).toContain('>Fit every row to its cells</text>')
  expect(still).not.toContain('@keyframes')
  // The first step has nothing before it, the last nothing after.
  expect(wheel({ prev: null })).not.toContain('Sketch')
  expect(wheel({ next: null })).not.toContain('Fit every row')

  // Mid-turn the drawing carries the motion, started as far in as the turn is.
  const early = wheel({ turn: { sinceMs: 150, isBack: false } })
  expect(early).toContain('@keyframes turn{from{transform:translateY(20px)}')
  expect(early).toContain('animation-delay:-150ms')
  expect(wheel({ turn: { sinceMs: 400, isBack: false } })).toContain('animation-delay:-400ms')
  // A plan rewritten to an earlier step turns the other way.
  expect(wheel({ turn: { sinceMs: 0, isBack: true } })).toContain('translateY(-20px)')
  // Once the turn is over the drawing is the still one again.
  expect(wheel({ turn: { sinceMs: TURN_MS, isBack: false } })).toBe(still)
  // Anyone who has asked their system for less motion gets none.
  expect(early).toContain('prefers-reduced-motion: reduce')

  // A name is text, never markup.
  const odd = wheel({ current: 'Fix <b> & "quotes"' })
  expect(odd).toContain('Fix &lt;b&gt; &amp; &quot;quotes&quot;')
  expect(isWellFormed(odd)).toBe(true)
})

test('a drawing stays readable whatever its text holds', () => {
  // A control character, an escape sequence, markup, and half an emoji.
  const svg = wheel({ current: 'Build\u0000 the\u001b[31m <b>wheel</b> & "more" \ud83d', next: 'Fit \ud83d\udc69\u200d\ud83d\udcbb rows' })
  expect(isWellFormed(svg)).toBe(true)
  expect(svg).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/)
  expect(svg).not.toMatch(/[\ud800-\udfff]/u)
  expect(svg).toContain('Build the[31m &lt;b&gt;wheel&lt;/b&gt; &amp; &quot;more&quot;')
  // A whole emoji is left whole.
  expect(svg).toContain('Fit \ud83d\udc69\u200d\ud83d\udcbb rows')
  // It can be made into the address a surface loads it from.
  expect(encodeURIComponent(svg).length).toBeGreaterThan(svg.length)
})

test('the wheel is as wide as the longest step, within limits', () => {
  const names = ['Read the band and its tests', 'Sketch five directions', 'Publish the mod']
  const w = wheelWidth(names)
  for (const n of names) expect(23 + textWidth(n, 13.5, 500)).toBeLessThanOrEqual(w)
  expect(wheelWidth(['Go'])).toBe(120)
  expect(wheelWidth(['A step whose name runs on for far longer than any band could ever hope to show'])).toBe(300)
  expect(wheelWidth(names, 200)).toBeLessThanOrEqual(200)
  // Wider letters take more room, and heavier text a little more again.
  expect(textWidth('WWWW', 12)).toBeGreaterThan(textWidth('iiii', 12))
  expect(textWidth('Build', 13.5, 500)).toBeGreaterThanOrEqual(textWidth('Build', 13.5, 400))
})

test('the tiles: two digits that roll to the next value', () => {
  const still = tilesSvg({ value: 7, from: null, sinceMs: 0, tone: 'working', scheme: 'auto' })
  expect(still).toContain('>0</text>')
  expect(still).toContain('>7</text>')
  // A leading nought is there to hold the column, and drawn fainter.
  expect(still).toContain('opacity=".38">0</text>')
  expect(still).not.toContain('@keyframes')
  expect(still.includes(`width="${TILES_W}"`)).toBe(true)

  // Counting down from 8 to 7, the 7 comes up from below as the 8 leaves.
  const rolling = tilesSvg({ value: 7, from: 8, sinceMs: 100, tone: 'working', scheme: 'auto' })
  expect(rolling).toContain('@keyframes roll{from{transform:none}to{transform:translateY(-30px)}}')
  expect(rolling).toContain('>8</text>')
  expect(rolling).toContain('y="45"')
  expect(rolling).toContain('animation-delay:-100ms')
  // Only the digit that changed moves: from 10 to 9 both do, from 8 to 7 one.
  expect(tilesSvg({ value: 9, from: 10, sinceMs: 0, tone: 'working', scheme: 'auto' }).split('class="roll"').length - 1).toBe(2)
  expect(rolling.split('class="roll"').length - 1).toBe(1)
  // An estimate that grows rolls the other way.
  expect(tilesSvg({ value: 9, from: 7, sinceMs: 0, tone: 'working', scheme: 'auto' })).toContain('translateY(30px)')
  // After the roll, or with no change, it is the still drawing.
  expect(tilesSvg({ value: 7, from: 8, sinceMs: TURN_MS, tone: 'working', scheme: 'auto' })).toBe(still)
  expect(tilesSvg({ value: 7, from: 7, sinceMs: 0, tone: 'working', scheme: 'auto' })).toBe(still)
  // Two digits are all the tiles hold.
  expect(tilesSvg({ value: 250, from: null, sinceMs: 0, tone: 'working', scheme: 'auto' })).toContain('>9</text>')
})
