// Self-contained by rule: the engine reads this file alone to hold every
// $.state key the module names, so it may not import or export elsewhere.

declare module 'claude-code' {
  interface PluginState {
    'ember-hud': {
      /** The run in flight: its stages, when they started, what steps cost. */
      run: {
        steps: { content: string; status: 'pending' | 'in_progress' | 'completed' }[]
        /** The task's own name, taken from the request that started it. */
        title: string | null
        /** When the plan first appeared. */
        startedAt: number
        /** When the current stage became the current one. */
        stepStartedAt: number
        /** Measured, pause-free cost of each finished stage, in ms. */
        durations: number[]
        /** What the whole run was estimated to cost when it began, in ms. */
        estAtStart: number
      } | null
      /** Time the clock does not count: Claude waiting on the person. */
      pause: {
        /** Paused ms inside the current stage. */
        stepMs: number
        /** Paused ms across the whole run. */
        planMs: number
        /** When the present wait began, or null while nothing waits. */
        since: number | null
      }
      /** What the running tool is doing, in plain language. */
      now: string | null
      /** The question Claude put to the person, and when. */
      waiting: { label: string; since: number } | null
      /** The task's name: a first reading of the goal, then a real summary. */
      title: { text: string; isSummary: boolean; src: string } | null
      /** The wheel's last turn: the step it left, the step it reached, and when. */
      roll: { from: number; to: number; at: number } | null
      /** The number on the tiles, what it read before, and when it changed. */
      mins: { from: number | null; to: number; at: number } | null
      /** The instruments the band keeps whether or not a task is running. */
      meter: { lastIn: number; lastOut: number; total: number; tools: number }
      ctx: { tokens?: number; window: number; percent?: number } | null
      startedAt: number
      isHidden: boolean
      /** The run that just closed: what it really took against the estimate. */
      finished: {
        at: number
        actualMs: number
        estMs: number
        title: string | null
        stages: number
        /** The step the run ended on. Absent on a reading an earlier version stored. */
        last?: string | null
      } | null
    }
  }
}
