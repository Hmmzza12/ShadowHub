import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { parallax } from '@/features/motion/pack-3'
import { glassArt, type GlassArt } from './glass-art'
import { useGlass } from './use-glass'
import { useWallpaperTint } from './use-wallpaper-tint'
import { veilFor } from './glass-model'
import { glassFocus } from './glass-store'
import './glass.css'

interface Shown extends GlassArt {
  key: number
}

/**
 * The backdrop behind the app: the current game's art, blurred once (glass-art.ts) and shown with a
 * 250 ms crossfade when the game changes. Rendered once by the desktop shell and once by TV mode.
 */
export function GlassBackdrop({ tv = false }: { tv?: boolean }) {
  const mode = useGlass(tv)
  // D93: the wallpaper's colour covers the flat grey Windows draws while the window is not the active one.
  const wallpaper = useWallpaperTint(mode === 'desktop')
  const { appearance } = useAppearance()
  const strength = useUiPreferencesQuery().data?.glassStrength ?? 'calm'
  const artId = useSyncExternalStore(glassFocus.subscribe, glassFocus.get)
  const [layers, setLayers] = useState<Shown[]>([])
  const counter = useRef(0)
  // D66 (31): on the desktop the art moves a few pixels against the mouse; nothing moves while the
  // mouse is still, and nothing is listened to outside Glass's art.
  const shift = useRef<HTMLDivElement>(null)
  const art = mode === 'art' && !tv
  useEffect(() => {
    if (!art) return
    let last = 0
    const move = (event: MouseEvent) => {
      const now = performance.now()
      if (now - last < 80 || !shift.current) return
      last = now
      parallax(shift.current, {
        x: event.clientX / window.innerWidth - 0.5,
        y: event.clientY / window.innerHeight - 0.5,
      })
    }
    const leave = () => shift.current && parallax(shift.current, null)
    window.addEventListener('mousemove', move, { passive: true })
    document.documentElement.addEventListener('mouseleave', leave)
    return () => {
      window.removeEventListener('mousemove', move)
      document.documentElement.removeEventListener('mouseleave', leave)
    }
  }, [art])
  useEffect(() => {
    if (mode !== 'art' || !artId) return
    let current = true
    void glassArt(artId).then((art) => {
      if (!current || !art) return
      counter.current += 1
      const next = { ...art, key: counter.current }
      setLayers((now) => [...now.slice(-1), next])
      // The picture underneath is only needed while the new one fades in.
      window.setTimeout(
        () =>
          current && setLayers((now) => now.filter((l) => l.key === next.key)),
        400,
      )
    })
    return () => {
      current = false
    }
  }, [mode, artId])
  if (appearance.resolvedThemeId !== 'glass' || mode === null) return null
  const top = layers[layers.length - 1]
  // The veil: 28 to 40 %, stronger for very bright art; slate has none to speak of.
  const veil = top && mode === 'art' ? veilFor(strength, top.brightness) : 0.3
  return (
    <div
      className="sh-glass"
      data-mode={mode}
      aria-hidden="true"
      style={{ ['--glass-veil' as string]: String(veil) }}
    >
      {mode === 'art' ? (
        <div className="sh-glass__shift" ref={shift}>
          {layers.map((layer, index) => (
            <span
              key={layer.key}
              className="sh-glass__layer"
              data-fresh={
                index === layers.length - 1 && layers.length > 1
                  ? ''
                  : undefined
              }
              style={{ backgroundImage: `url(${layer.url})` }}
            />
          ))}
        </div>
      ) : null}
      {mode === 'art' ? <span className="sh-glass__veil" /> : null}
      {mode === 'desktop' ? (
        <span
          className="sh-glass__tint"
          style={wallpaper ? { background: wallpaper } : undefined}
        />
      ) : null}
    </div>
  )
}
