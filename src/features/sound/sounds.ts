import spriteMap from '@/assets/sounds/sprite.json'

/**
 * D67, D88: SHADOW HUB's own sounds, the 31 of the board's sound pack (round 7). They were synthesised for the
 * app and rendered into one small audio file, `src/assets/sounds/sprite.webm` (Opus, with `sprite.mp3` as the
 * fallback), whose map `sprite.json` gives each sound's start and length in milliseconds. Nothing here is
 * licensed from anyone. This file is the catalogue: what each sound is called, where it belongs, and which
 * piece of the file it is. The engine plays them.
 */

/** The names the sprite map uses. */
export type SpriteName = keyof typeof spriteMap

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
  | 'barShow'
  | 'barHide'
  | 'intro'
  | 'shadowEnter'
  | 'openGame'
  | 'launch'
  | 'sessionSummary'
  | 'sleep'
  | 'favorite'
  | 'wishlist'
  | 'achievement'
  | 'rare'
  | 'backup'
  | 'toast'
  | 'error'
  | 'scoreTick'
  | 'ratingSaved'
  | 'beaten'
  | 'hold'
  | 'connected'
  | 'disconnected'
  | 'roulette'

/** The sprite map as Howler wants it: name → [start ms, length ms]. */
export const SPRITE = spriteMap as Record<SpriteName, [number, number]>

export type SoundGroup =
  'Navigation' | 'Big moments' | 'Feedback' | 'Ratings' | 'System'

export interface SoundInfo {
  /** Which piece of the sound file it is. */
  sprite: SpriteName
  group: SoundGroup
  name: string
  about: string
}

export const SOUNDS: Record<SoundId, SoundInfo> = {
  move: {
    sprite: 'move',
    group: 'Navigation',
    name: 'Move between games',
    about:
      'A soft wooden tock; its pitch shifts a little with each game, so moving along a row sounds alive.',
  },
  row: {
    sprite: 'row',
    group: 'Navigation',
    name: 'Row change (up / down)',
    about: 'Same tock, lower and rounder, for moving between rows or sections.',
  },
  edge: {
    sprite: 'edge',
    group: 'Navigation',
    name: 'Edge bump',
    about:
      'A soft thud when you hit the end of a row, so you know there’s nothing further.',
  },
  focus: {
    sprite: 'focus',
    group: 'Navigation',
    name: 'Focus move',
    about:
      'The tiniest tick when focus moves. Throttled when holding a direction.',
  },
  select: {
    sprite: 'select',
    group: 'Navigation',
    name: 'Select / A',
    about: 'A soft, round confirm.',
  },
  back: {
    sprite: 'back',
    group: 'Navigation',
    name: 'Back / B',
    about: 'A short step down.',
  },
  tab: {
    sprite: 'tab',
    group: 'Navigation',
    name: 'Tab switch (LT / RT)',
    about: 'A quick airy swipe.',
  },
  quickOpen: {
    sprite: 'menu-open',
    group: 'Navigation',
    name: 'Quick menu open',
    about: 'The sheet slides in.',
  },
  quickClose: {
    sprite: 'menu-close',
    group: 'Navigation',
    name: 'Quick menu close',
    about: 'And slides out.',
  },
  barShow: {
    sprite: 'bar-show',
    group: 'Navigation',
    name: 'Top bar shows',
    about: 'The icon dock comes back.',
  },
  barHide: {
    sprite: 'bar-hide',
    group: 'Navigation',
    name: 'Top bar hides',
    about: 'The icon dock slides away.',
  },
  intro: {
    sprite: 'intro',
    group: 'Big moments',
    name: 'First-launch intro',
    about: 'The logo sting.',
  },
  shadowEnter: {
    sprite: 'shadow-enter',
    group: 'Big moments',
    name: 'Shadow Mode enters',
    about: 'The signature sting: deep, then bright.',
  },
  openGame: {
    sprite: 'open-game',
    group: 'Big moments',
    name: 'Open a game',
    about: 'A rising swell as the art fills the screen.',
  },
  launch: {
    sprite: 'launch',
    group: 'Big moments',
    name: 'Game launch (splash)',
    about: 'A powerful build-up before the game starts.',
  },
  sessionSummary: {
    sprite: 'session-summary',
    group: 'Big moments',
    name: 'Session summary',
    about: 'A gentle welcome back.',
  },
  sleep: {
    sprite: 'sleep',
    group: 'Big moments',
    name: 'Sleep / power off',
    about: 'Winds down as the screen fades.',
  },
  favorite: {
    sprite: 'favorite',
    group: 'Feedback',
    name: 'Favorite ★',
    about: 'A little sparkle.',
  },
  wishlist: {
    sprite: 'wishlist',
    group: 'Feedback',
    name: 'Wishlist ♥',
    about: 'A soft pop.',
  },
  achievement: {
    sprite: 'achievement',
    group: 'Feedback',
    name: 'Achievement unlocked',
    about: 'A warm chime with a shimmer.',
  },
  rare: {
    sprite: 'achievement-rare',
    group: 'Feedback',
    name: 'Rare achievement (10% or less)',
    about: 'A bigger, golden version.',
  },
  backup: {
    sprite: 'backup-done',
    group: 'Feedback',
    name: 'Backup done',
    about: 'Two calm notes: safe.',
  },
  toast: {
    sprite: 'toast',
    group: 'Feedback',
    name: 'Toast',
    about: 'A tiny blip.',
  },
  error: {
    sprite: 'error',
    group: 'Feedback',
    name: 'Error / no results',
    about: 'A muted bump, never harsh.',
  },
  scoreTick: {
    sprite: 'score-tick',
    group: 'Ratings',
    name: 'Score step',
    about: 'Its pitch rises with the score.',
  },
  ratingSaved: {
    sprite: 'rating-saved',
    group: 'Ratings',
    name: 'Rating saved',
    about: 'A bright three-note confirm.',
  },
  beaten: {
    sprite: 'beaten',
    group: 'Ratings',
    name: 'Marked as Beaten',
    about: 'A small celebration.',
  },
  hold: {
    sprite: 'hold-menu',
    group: 'System',
    name: 'Hold ≡ (ring fills)',
    about: 'Rises while you hold, ends when the menu opens.',
  },
  connected: {
    sprite: 'pad-connected',
    group: 'System',
    name: 'Controller connected',
    about: 'Two quick notes up.',
  },
  disconnected: {
    sprite: 'pad-disconnected',
    group: 'System',
    name: 'Controller disconnected',
    about: 'Two notes down.',
  },
  roulette: {
    sprite: 'roulette',
    group: 'System',
    name: 'Roulette tick → land',
    about:
      'Ticks that slow down, then a landing chord (Pick for me). Kept for later.',
  },
}

/** The 31 sound ids, in the board's order. */
export const SOUND_IDS = Object.keys(SOUNDS) as SoundId[]
