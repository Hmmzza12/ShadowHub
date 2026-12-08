/**
 * D67: SHADOW HUB's own sounds, ported one for one from dec6-pack/sounds.html. Every sound is made in code
 * with Web Audio (oscillators and filtered noise): no audio files, no samples, nothing licensed from
 * anyone. Frequencies, envelopes and timings are the board's.
 */

export type SoundId =
  | 'move'
  | 'row'
  | 'edge'
  | 'focus'
  | 'select'
  | 'back'
  | 'tab'
  | 'quickOpen'
  | 'quickClose'
  | 'openGame'
  | 'shadowEnter'
  | 'launch'
  | 'favorite'
  | 'wishlist'
  | 'achievement'
  | 'rare'
  | 'backup'
  | 'sessionSummary'
  | 'toast'
  | 'error'
  | 'hold'
  | 'connected'
  | 'disconnected'
  | 'sleep'
  | 'roulette'

/** What a sound needs to be made: the context, the master volume and a "quiet" flag for repeats. */
export interface Voice {
  ctx: AudioContext
  master: GainNode
  /** Called once for each source that was started, and again when it has ended. */
  started: () => void
  ended: () => void
}

interface ToneOptions {
  type?: OscillatorType
  g?: number
  to?: number | null
  at?: number
  a?: number
}

interface NoiseOptions {
  g?: number
  f?: number
  q?: number
  to?: number | null
  at?: number
  type?: BiquadFilterType
}

interface ChordOptions extends ToneOptions {
  step?: number
}

export function tone(v: Voice, f: number, d: number, o: ToneOptions = {}) {
  const { type = 'sine', g = 0.3, to = null, at = 0, a = 0.004 } = o
  const t = v.ctx.currentTime + at
  const osc = v.ctx.createOscillator()
  const gain = v.ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(f, t)
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t + d)
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(g, t + a)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + d)
  osc.connect(gain)
  gain.connect(v.master)
  v.started()
  osc.onended = v.ended
  osc.start(t)
  osc.stop(t + d + 0.02)
}

export function noise(v: Voice, d: number, o: NoiseOptions = {}) {
  const { g = 0.2, f = 1200, q = 0.8, to = null, at = 0, type = 'bandpass' } = o
  const t = v.ctx.currentTime + at
  const length = Math.max(1, Math.floor(v.ctx.sampleRate * d))
  const buffer = v.ctx.createBuffer(1, length, v.ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1
  const source = v.ctx.createBufferSource()
  source.buffer = buffer
  const filter = v.ctx.createBiquadFilter()
  filter.type = type
  filter.frequency.setValueAtTime(f, t)
  if (to) filter.frequency.exponentialRampToValueAtTime(to, t + d)
  filter.Q.value = q
  const gain = v.ctx.createGain()
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(g, t + d * 0.3)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + d)
  source.connect(filter)
  filter.connect(gain)
  gain.connect(v.master)
  v.started()
  source.onended = v.ended
  source.start(t)
  source.stop(t + d)
}

export function chord(
  v: Voice,
  frequencies: number[],
  d: number,
  o: ChordOptions = {},
) {
  frequencies.forEach((f, i) =>
    tone(v, f, d, { ...o, at: (o.at ?? 0) + i * (o.step ?? 0) }),
  )
}

/** What a sound is told besides the voice: which game along a row, and whether it repeats quickly. */
export interface Hints {
  /** The position along a row (the move sound's pitch changes a little with it). */
  position: number
  /** A repeat of a tick inside 140 ms: quieter. */
  quiet: boolean
}

type Make = (v: Voice, h: Hints) => void

export const SOUNDS: Record<
  SoundId,
  { name: string; about: string; make: Make }
> = {
  move: {
    name: 'Move between games',
    about:
      'A soft wooden tock; its pitch shifts a little with each game, so moving along a row sounds alive.',
    make: (v, h) => {
      const f = 760 * Math.pow(2, ((h.position % 7) - 3) / 36)
      tone(v, f, 0.07, {
        type: 'sine',
        g: h.quiet ? 0.1 : 0.18,
        to: f * 0.82,
        a: 0.002,
      })
      noise(v, 0.025, { g: h.quiet ? 0.04 : 0.07, f: 3200, q: 2.5 })
    },
  },
  row: {
    name: 'Row change (up / down)',
    about: 'Same tock, lower and rounder, for moving between rows or sections.',
    make: (v) => {
      tone(v, 470, 0.09, { type: 'sine', g: 0.17, to: 400, a: 0.002 })
      noise(v, 0.03, { g: 0.05, f: 1800, q: 2 })
    },
  },
  edge: {
    name: 'Edge bump',
    about:
      'A soft thud when you hit the end of a row, so you know there’s nothing further.',
    make: (v) =>
      tone(v, 150, 0.12, { type: 'sine', g: 0.2, to: 110, a: 0.002 }),
  },
  focus: {
    name: 'Focus move',
    about:
      'The tiniest tick when focus moves. Throttled when holding a direction.',
    make: (v, h) =>
      tone(v, 2400, 0.035, { type: 'triangle', g: h.quiet ? 0.05 : 0.09 }),
  },
  select: {
    name: 'Select / A',
    about: 'A soft, round confirm.',
    make: (v) => {
      tone(v, 660, 0.09, { type: 'triangle', g: 0.22 })
      tone(v, 990, 0.12, { type: 'sine', g: 0.12, at: 0.03 })
    },
  },
  back: {
    name: 'Back / B',
    about: 'A short step down.',
    make: (v) => tone(v, 520, 0.08, { type: 'triangle', g: 0.18, to: 360 }),
  },
  tab: {
    name: 'Tab switch (LT / RT)',
    about: 'A quick airy swipe.',
    make: (v) => noise(v, 0.16, { g: 0.16, f: 900, to: 3200, q: 0.7 }),
  },
  quickOpen: {
    name: 'Quick menu open',
    about: 'The sheet slides in.',
    make: (v) => {
      noise(v, 0.18, { g: 0.12, f: 600, to: 2400, q: 1 })
      tone(v, 440, 0.14, { g: 0.06, to: 660, at: 0.04 })
    },
  },
  quickClose: {
    name: 'Quick menu close',
    about: 'And slides out.',
    make: (v) => noise(v, 0.15, { g: 0.1, f: 2400, to: 600, q: 1 }),
  },
  openGame: {
    name: 'Open a game',
    about: 'A rising swell as the art fills the screen.',
    make: (v) => {
      tone(v, 220, 0.5, { type: 'sine', g: 0.14, to: 440, a: 0.08 })
      tone(v, 330, 0.5, {
        type: 'triangle',
        g: 0.06,
        to: 660,
        a: 0.1,
        at: 0.05,
      })
      noise(v, 0.45, { g: 0.06, f: 400, to: 4000, q: 0.5, at: 0.05 })
    },
  },
  shadowEnter: {
    name: 'Shadow Mode enters',
    about: 'The signature sting: deep, then bright.',
    make: (v) => {
      chord(v, [110, 165], 0.9, { type: 'sine', g: 0.12, a: 0.05 })
      chord(v, [440, 554, 659, 880], 1.1, {
        type: 'triangle',
        g: 0.05,
        step: 0.07,
        at: 0.25,
        a: 0.02,
      })
      noise(v, 0.7, { g: 0.05, f: 300, to: 5000, q: 0.4 })
    },
  },
  launch: {
    name: 'Game launch (splash)',
    about: 'A powerful build-up before the game starts.',
    make: (v) => {
      tone(v, 110, 1.2, { type: 'sawtooth', g: 0.05, to: 220, a: 0.3 })
      tone(v, 220, 1.2, { type: 'sine', g: 0.12, to: 440, a: 0.3 })
      noise(v, 1.1, { g: 0.08, f: 200, to: 6000, q: 0.5 })
      chord(v, [523, 659, 784], 0.8, {
        type: 'triangle',
        g: 0.06,
        at: 1.0,
        step: 0.04,
      })
    },
  },
  favorite: {
    name: 'Favorite ★',
    about: 'A little sparkle.',
    make: (v) =>
      chord(v, [1320, 1760, 2640], 0.22, {
        type: 'sine',
        g: 0.07,
        step: 0.045,
      }),
  },
  wishlist: {
    name: 'Wishlist ♥',
    about: 'A soft pop.',
    make: (v) => {
      tone(v, 880, 0.1, { type: 'sine', g: 0.16, to: 1320 })
      tone(v, 1320, 0.12, { type: 'sine', g: 0.06, at: 0.06 })
    },
  },
  achievement: {
    name: 'Achievement unlocked',
    about: 'A warm chime with a shimmer.',
    make: (v) => {
      chord(v, [784, 988, 1175, 1568], 0.9, {
        type: 'triangle',
        g: 0.08,
        step: 0.08,
      })
      chord(v, [1568, 2093], 1.2, {
        type: 'sine',
        g: 0.04,
        at: 0.3,
        step: 0.06,
      })
    },
  },
  rare: {
    name: 'Rare achievement (10% or less)',
    about: 'A bigger, golden version.',
    make: (v) => {
      chord(v, [523, 659, 784, 1047, 1319], 1.4, {
        type: 'triangle',
        g: 0.08,
        step: 0.09,
      })
      noise(v, 1, { g: 0.04, f: 6000, q: 3, at: 0.3 })
      chord(v, [2093, 2637], 1.4, {
        type: 'sine',
        g: 0.035,
        at: 0.5,
        step: 0.08,
      })
    },
  },
  backup: {
    name: 'Backup done',
    about: 'Two calm notes: safe.',
    make: (v) => {
      tone(v, 587, 0.25, { type: 'sine', g: 0.14 })
      tone(v, 880, 0.35, { type: 'sine', g: 0.12, at: 0.12 })
    },
  },
  sessionSummary: {
    name: 'Session summary',
    about: 'A gentle welcome back.',
    make: (v) =>
      chord(v, [392, 494, 587], 0.6, { type: 'sine', g: 0.08, step: 0.06 }),
  },
  toast: {
    name: 'Toast',
    about: 'A tiny blip.',
    make: (v) => tone(v, 1200, 0.06, { type: 'sine', g: 0.08 }),
  },
  error: {
    name: 'Error / no results',
    about: 'A muted bump, never harsh.',
    make: (v) => {
      tone(v, 180, 0.16, { type: 'sine', g: 0.22, to: 130 })
      tone(v, 140, 0.16, { type: 'triangle', g: 0.08, at: 0.08, to: 110 })
    },
  },
  hold: {
    name: 'Hold ≡ (ring fills)',
    about: 'Rises while you hold, ends when the menu opens.',
    make: (v) => {
      tone(v, 300, 0.7, { type: 'sine', g: 0.08, to: 900, a: 0.05 })
      tone(v, 900, 0.15, { type: 'triangle', g: 0.12, at: 0.7 })
    },
  },
  connected: {
    name: 'Controller connected',
    about: 'Two quick notes up.',
    make: (v) => {
      tone(v, 660, 0.1, { type: 'triangle', g: 0.14 })
      tone(v, 990, 0.14, { type: 'triangle', g: 0.14, at: 0.09 })
    },
  },
  disconnected: {
    name: 'Controller disconnected',
    about: 'Two notes down.',
    make: (v) => {
      tone(v, 990, 0.1, { type: 'triangle', g: 0.12 })
      tone(v, 660, 0.16, { type: 'triangle', g: 0.12, at: 0.09 })
    },
  },
  sleep: {
    name: 'Sleep / power off',
    about: 'Winds down as the screen fades.',
    make: (v) => {
      tone(v, 660, 0.9, { type: 'sine', g: 0.12, to: 110, a: 0.02 })
      noise(v, 0.8, { g: 0.04, f: 3000, to: 200, q: 0.5 })
    },
  },
  roulette: {
    name: 'Roulette tick → land',
    about:
      'Ticks that slow down, then a landing chord (Pick for me). Kept for later.',
    make: (v) => {
      let t = 0
      let gap = 0.05
      for (let i = 0; i < 18; i += 1) {
        tone(v, 1800, 0.03, { type: 'square', g: 0.03, at: t })
        t += gap
        gap *= 1.13
      }
      chord(v, [523, 659, 784], 0.6, {
        type: 'triangle',
        g: 0.08,
        at: t + 0.05,
        step: 0.03,
      })
    },
  },
}

/** The 25 sound ids, in the board's order. */
export const SOUND_IDS = Object.keys(SOUNDS) as SoundId[]
