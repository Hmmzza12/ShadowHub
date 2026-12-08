import { animateFromTo, animateTo, motionAllowed } from './motion'

/**
 * The start-up logo (D66, part 4), board 36's first-launch logo made short: the icon fades in and
 * scales 0.8 → 1.04 → 1 with a −8° turn (380 ms), one soft glow pulses behind it, the wordmark rises
 * 12 px and fades in 120 ms later (240 ms), and the layer fades away (160 ms) so the whole thing is
 * over by 700 ms. Only transform and opacity; the layer is removed by the caller when this resolves.
 * With motion off it resolves at once.
 */
export async function startupLogo(parts: {
  layer: HTMLElement
  icon: HTMLElement
  glow: HTMLElement | null
  word: HTMLElement | null
}) {
  const { layer, icon, glow, word } = parts
  if (!motionAllowed()) return
  void animateFromTo(
    icon,
    { opacity: 0, scale: 0.8, rotate: -8 },
    { opacity: 1, scale: 1.04, rotate: 0 },
    { duration: 300, ease: 'outCubic' },
  ).then(() => animateTo(icon, { scale: 1 }, { duration: 80 }))
  if (glow)
    void animateFromTo(
      glow,
      { opacity: 0, scale: 0.9 },
      { opacity: 0.9, scale: 1.1 },
      { duration: 260 },
    ).then(() =>
      animateTo(glow, { opacity: 0.35, scale: 1 }, { duration: 200 }),
    )
  if (word)
    void animateFromTo(
      word,
      { opacity: 0, translateY: 12 },
      { opacity: 1, translateY: 0 },
      { duration: 240, delay: 120, ease: 'outQuad' },
    )
  await animateTo(layer, { opacity: 0 }, { duration: 160, delay: 540 })
}
