import { useEffect, useState } from 'react'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { useRunningGame } from '@/features/shell/shell-data'
import { defaultUiPreferences } from '@/lib/ui-ipc'
import { clearWindowBackdrop, setWindowBackdrop } from './window-backdrop'
import { isSoftwareRendering } from './glass-art'
import { glassMode, wantsMica, type GlassMode } from './glass-model'

/**
 * D65: decides what Glass draws (the game's art, Acrylic or solid panels) and writes it on the page
 * (`data-glass`, `data-glass-strength`, `--glass-veil`) so every screen follows without knowing it.
 * Returns the mode, or null when the theme is not Glass.
 */
export function useGlass(tv: boolean): GlassMode | null {
  const { appearance } = useAppearance()
  const ui = useUiPreferencesQuery().data ?? defaultUiPreferences
  const running = useRunningGame() !== null
  const [mica, setMica] = useState(false)
  const active = appearance.resolvedThemeId === 'glass'
  // Asked of the graphics driver once, and only when Glass is the theme.
  const [software, setSoftware] = useState<boolean | null>(null)
  if (active && software === null) setSoftware(isSoftwareRendering())
  const conditions = {
    background: ui.glassBackground,
    tv,
    performance: ui.performanceMode,
    gameRunning: running,
    softwareRendering: software === true,
  }
  const wantMica = active && wantsMica(conditions)
  const strength = ui.glassStrength
  useEffect(() => {
    // Shadow Mode is never see-through: whatever the desktop had asked of Windows is taken away on arrival.
    if (tv) clearWindowBackdrop()
  }, [tv])
  useEffect(() => {
    // Windows is asked only when "My desktop" is wanted, told again when it no longer is, and again when
    // Calm becomes Strong (the effect follows it).
    let current = true
    setWindowBackdrop(wantMica, strength)
      .then((applied) => current && setMica(wantMica && applied))
      .catch(() => current && setMica(false))
    return () => {
      current = false
    }
  }, [wantMica, strength])
  const mode = active
    ? glassMode({ ...conditions, micaApplied: wantMica && mica })
    : null
  useEffect(() => {
    const root = document.documentElement
    if (mode === null) {
      delete root.dataset.glass
      delete root.dataset.glassStrength
      return
    }
    root.dataset.glass = mode
    root.dataset.glassStrength = strength
    return () => {
      delete root.dataset.glass
      delete root.dataset.glassStrength
    }
  }, [mode, strength])
  return mode
}
