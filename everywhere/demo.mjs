// Made-up tasks, for looking at the band without a tool running and for the
// pictures in the README. Nothing here is read from a real session.

import { ANTIGRAVITY_APPS, ANTIGRAVITY_BOX } from './antigravity.mjs'
import { CODEX_APPS, CODEX_BOX } from './codex.mjs'

const MIN = 60_000

/**
 * @param {number} now
 * @param {{ everywhere?: boolean }} [opts]  dock to whichever window is in front
 * @returns {import('./view.mjs').Session[]}
 */
export function demoSessions(now, opts = {}) {
  const anywhere = opts.everywhere ? ['*'] : null
  // In front of any app at all, its text box is whichever is lowest in its window.
  /** @type {import('./codex.mjs').TextBox | null} */
  const anyBox = opts.everywhere ? { marks: [], radius: 14, lift: 124 } : null
  const base = {
    ask: null,
    steps: null,
    planStartedAt: 0,
    stepStartedAt: 0,
    durations: [],
    trail: [],
    nowLine: null,
    endedAt: null,
    wasAborted: false,
    asked: null,
    context: null,
    counts: [],
    stepsSoFar: null,
  }
  return [
    {
      ...base,
      host: 'codex',
      label: 'Codex',
      apps: anywhere ?? CODEX_APPS,
      box: anyBox ?? CODEX_BOX,
      id: 'demo:codex-open',
      goal: 'Ship the offline sync fix',
      trail: [
        { text: 'Reading the sync queue', did: 'Read the sync queue', next: null, at: now - 9 * MIN },
        { text: 'Reproducing the dropped write', did: 'Reproduced the dropped write', next: 'Patching the retry path', at: now - 4 * MIN },
      ],
      nowLine: 'Running npm test',
      startedAt: now - 12 * MIN - 20_000,
      context: 43,
      counts: ['14 commands', '3 edits'],
      updatedAt: now - 600,
    },
    {
      ...base,
      host: 'antigravity',
      label: 'Antigravity',
      apps: anywhere ?? ANTIGRAVITY_APPS,
      box: anyBox ?? ANTIGRAVITY_BOX,
      id: 'demo:antigravity-plan',
      goal: 'Redesign the pricing page',
      steps: [
        { content: 'Audit the current page', status: 'completed' },
        { content: 'Draft three layouts', status: 'completed' },
        { content: 'Build the chosen layout', status: 'in_progress' },
        { content: 'Check it on a phone', status: 'pending' },
        { content: 'Write the hand-off notes', status: 'pending' },
      ],
      planStartedAt: now - 7 * MIN,
      stepStartedAt: now - 70_000,
      durations: [140_000, 205_000],
      startedAt: now - 7 * MIN,
      stepsSoFar: 31,
      updatedAt: now - 900,
    },
    {
      ...base,
      host: 'codex',
      label: 'Codex',
      apps: anywhere ?? CODEX_APPS,
      box: anyBox ?? CODEX_BOX,
      id: 'demo:codex-done',
      goal: 'Tidy the release notes',
      trail: [
        { text: 'Collecting merged changes', did: 'Collected merged changes', next: null, at: now - 8 * MIN },
        { text: 'Writing the notes', did: 'Wrote the notes', next: null, at: now - 5 * MIN },
      ],
      startedAt: now - 9 * MIN,
      endedAt: now - 2 * MIN,
      context: 28,
      counts: ['6 commands', '1 edit'],
      updatedAt: now - 2 * MIN,
    },
    {
      ...base,
      host: 'antigravity',
      label: 'Antigravity',
      apps: anywhere ?? ANTIGRAVITY_APPS,
      box: anyBox ?? ANTIGRAVITY_BOX,
      id: 'demo:antigravity-quiet',
      goal: 'Migrate the settings store',
      trail: [{ text: 'Run the migration on a copy', did: null, next: null, at: now - 6 * MIN }],
      startedAt: now - 11 * MIN,
      stepsSoFar: 18,
      updatedAt: now - 4 * MIN,
    },
  ]
}
