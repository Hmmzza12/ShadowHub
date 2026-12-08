/**
 * D65 Glass: the rules that do not need a screen. When the background is the game's art, the art is
 * blurred ONCE into a small picture (never a live blur of a large area), a dark veil keeps text readable
 * (stronger for very bright art), and the whole look falls back to solid panels when it would cost too
 * much (performance mode, a running game, software rendering).
 */
export type GlassBackground = 'art' | 'desktop'
export type GlassStrength = 'calm' | 'strong'
/** What Glass draws behind its panels right now: the game's art, Windows' Mica, or a solid tint. */
export type GlassMode = 'art' | 'desktop' | 'solid'

export interface GlassConditions {
  background: GlassBackground
  /** TV mode is full screen and always uses the game's art. */
  tv: boolean
  performance: boolean
  gameRunning: boolean
  softwareRendering: boolean
  /** Whether Windows accepted Mica for this window (Windows 11); asked only when "My desktop" is wanted. */
  micaApplied: boolean
}

export function glassMode(c: GlassConditions): GlassMode {
  // No blur, no art work, nothing live: the same layout on solid panels.
  if (c.performance || c.gameRunning || c.softwareRendering) return 'solid'
  if (c.tv) return 'art'
  if (c.background === 'desktop') return c.micaApplied ? 'desktop' : 'solid'
  return 'art'
}

/** Live blur is for small floating parts only (menus, the quick menu, dialogs), and never on solid. */
export function liveBlur(mode: GlassMode) {
  return mode !== 'solid'
}

/** Whether Mica should be asked of Windows at all (it is the one background that needs a request). */
export function wantsMica(
  c: Pick<
    GlassConditions,
    'background' | 'tv' | 'performance' | 'gameRunning' | 'softwareRendering'
  >,
) {
  return (
    c.background === 'desktop' &&
    !c.tv &&
    !c.performance &&
    !c.gameRunning &&
    !c.softwareRendering
  )
}

/** Panels are the same dark glass on every background: how much of it shows through. */
export const PANEL_ALPHA: Record<GlassStrength, number> = {
  calm: 0.38,
  strong: 0.24,
}
export const PANEL_RGB: [number, number, number] = [18, 18, 22]

/** The size of the one cached picture each game's art is blurred into. */
export const ART_WIDTH = 96
export const ART_HEIGHT = 54

export interface Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
}

/** Rec. 709 luma of one pixel, 0 to 255. */
function luma(r: number, g: number, b: number) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** A softened copy: a 3 by 3 box blur, `passes` times (three passes read as a gaussian). */
export function blurPixels(source: Pixels, passes = 3): Pixels {
  const { width, height } = source
  let from = new Uint8ClampedArray(source.data)
  let to = new Uint8ClampedArray(source.data.length)
  for (let pass = 0; pass < passes; pass += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        for (let channel = 0; channel < 4; channel += 1) {
          let sum = 0
          let count = 0
          for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              const nx = Math.min(width - 1, Math.max(0, x + dx))
              const ny = Math.min(height - 1, Math.max(0, y + dy))
              sum += from[(ny * width + nx) * 4 + channel]!
              count += 1
            }
          }
          to[(y * width + x) * 4 + channel] = Math.round(sum / count)
        }
      }
    }
    ;[from, to] = [to, from]
  }
  return { data: from, width, height }
}

/**
 * How bright the art is, 0 to 1: the 99th percentile of its luma, so a small bright spot (a sun) counts
 * and a mostly dark picture with one highlight is not mistaken for a white one.
 */
export function brightness(pixels: Pixels): number {
  const values: number[] = []
  for (let i = 0; i < pixels.data.length; i += 4)
    values.push(luma(pixels.data[i]!, pixels.data[i + 1]!, pixels.data[i + 2]!))
  if (values.length === 0) return 0
  values.sort((a, b) => a - b)
  return (
    values[Math.min(values.length - 1, Math.floor(values.length * 0.99))]! / 255
  )
}

/**
 * The dark veil over the art, 28 to 40 % and stronger for very bright art (up to 70 %). Calm sits at the
 * top of the range; Strong lets more colour through and so starts lower.
 */
/** The strongest veil, for white or nearly white art. */
export const MAX_VEIL = 0.7

export function veilFor(strength: GlassStrength, bright: number): number {
  const base = strength === 'calm' ? 0.4 : 0.28
  const extra = Math.min(1, Math.max(0, bright - 0.4) / 0.4)
  return Math.min(MAX_VEIL, base + extra * (MAX_VEIL - base))
}
