import { launchSplash } from './pack-3'

/** The art on screen that the splash fills the screen with: the TV backdrop or the page's hero. */
function artOnScreen() {
  const image = document.querySelector<HTMLImageElement>(
    '.tv-backdrop img, [data-play-art] img',
  )
  return image ? (image.parentElement ? image : image) : null
}

/** The cover that was focused or selected, so it can zoom to the middle. */
function coverOnScreen() {
  const focused = document.activeElement?.closest?.<HTMLElement>(
    '.tv-cover, .tv-landscape',
  )
  return (
    focused?.querySelector<HTMLElement>('.tv-cover__art, .tv-landscape__art') ??
    document.querySelector<HTMLElement>(
      '.sh-tile[aria-current="true"] .sh-art',
    ) ??
    null
  )
}

/**
 * D66 (25): runs `launch` behind the launch splash. The splash fills the screen with the game's art
 * and dims away as the game opens; `launch` starts 620 ms in (at once when motion is off), and what
 * it returns, or throws, is what this returns, so callers keep their own success and error paths.
 */
export function splashThen<T>(
  title: string,
  launch: () => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    void launchSplash(
      { title, art: artOnScreen(), cover: coverOnScreen() },
      () => {
        launch().then(resolve, reject)
      },
    )
  })
}
