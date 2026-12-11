import { launchIpc } from '@/lib/launch-ipc'

/**
 * Watches the frames of a launch animation (numbers only, to the console and the program's log): how many frames the
 * last second had, the longest gap between two of them, how many gaps were over 50 ms, and whether the app showed
 * (opacity over 1 %) before the hand-off began. A launch that freezes or cuts shows up here without anyone watching.
 */
export function watchFrames(label: string) {
  const stamps: number[] = []
  const shown: number[] = []
  let marks: Record<string, number> = {}
  let live = true
  const tick = (now: number) => {
    if (!live) return
    stamps.push(now)
    const app = document.getElementById('root')
    shown.push(app ? Number(getComputedStyle(app).opacity) : 0)
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return {
    mark(name: string) {
      marks = { ...marks, [name]: performance.now() }
    },
    stop() {
      live = false
      if (stamps.length < 3) return
      const end = stamps[stamps.length - 1]!
      const last = stamps.filter((stamp) => stamp >= end - 1000)
      let longest = 0
      let longestAt = 0
      let over = 0
      for (let i = 1; i < last.length; i++) {
        const gap = last[i]! - last[i - 1]!
        if (gap > longest) {
          longest = gap
          longestAt = last[i - 1]!
        }
        if (gap > 50) over += 1
      }
      const reveal = marks.reveal ?? end
      const early = stamps.filter(
        (stamp, i) => stamp < reveal && shown[i]! > 0.05,
      ).length
      const flare = marks.flare ?? 0
      const lines: [string, number, number][] = [
        [`${label}-frames-last-second`, last.length, Math.round(longest)],
        [`${label}-gaps-over-50ms`, over, Math.round(longest)],
        [`${label}-app-shown-early`, early, 0],
        // Where the longest gap began, in ms after the reveal started (negative: before it).
        [
          `${label}-longest-gap-start-vs-reveal`,
          Math.round(Math.abs(longestAt - reveal)),
          longestAt < reveal ? 0 : 1,
        ],
        [
          `${label}-flare-to-reveal-ms`,
          flare && marks.reveal ? Math.round(marks.reveal - flare) : 0,
          stamps.length,
        ],
      ]
      for (const [what, a, b] of lines) {
        console.info(`[launch] ${what}: ${a} / ${b}`)
        void launchIpc.trace(what, a, b).catch(() => undefined)
      }
    },
  }
}
