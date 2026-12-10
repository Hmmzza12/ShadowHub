import { useEffect, useState } from 'react'
import { windowIpc } from '@/lib/window-ipc'

/**
 * D93: Windows draws Glass's "My desktop" (Mica or Acrylic) as a flat grey while the window is not the
 * active one. Glass covers that with a tint taken from the wallpaper's main colour, faded in when the
 * window loses focus and out when it has it again. This returns that colour (null until it is known, or
 * with no wallpaper picture) and keeps `data-glass-window` ("active" or "inactive") on the page, which the
 * stylesheet fades with. The app works the colour out once and keeps it until the wallpaper changes, so
 * asking again whenever the window becomes active costs a look at one file's date.
 */
export function useWallpaperTint(wanted: boolean) {
  const [tint, setTint] = useState<string | null>(null)
  useEffect(() => {
    if (!wanted) return
    let current = true
    const ask = () =>
      windowIpc
        .wallpaperTint()
        .then((colour) => current && setTint(colour))
        .catch(() => current && setTint(null))
    const root = document.documentElement
    const mark = () => {
      root.dataset.glassWindow = document.hasFocus() ? 'active' : 'inactive'
    }
    const focused = () => {
      mark()
      void ask()
    }
    mark()
    void ask()
    window.addEventListener('focus', focused)
    window.addEventListener('blur', mark)
    document.addEventListener('visibilitychange', mark)
    return () => {
      current = false
      window.removeEventListener('focus', focused)
      window.removeEventListener('blur', mark)
      document.removeEventListener('visibilitychange', mark)
      delete root.dataset.glassWindow
    }
  }, [wanted])
  return tint
}
