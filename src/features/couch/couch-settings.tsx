import { useEffect, useRef, useState } from 'react'
import { useController } from '@/features/controller/controller-context'
import { buttonActions, buttonHint } from '@/features/controller/input'
import { defaultCouchSettings } from '@/lib/couch-ipc'
import { appearanceIpc } from '@/lib/appearance-ipc'
import { useAppearance } from '@/features/appearance/appearance-context'
import { metadataError } from '@/lib/metadata-ipc'
import { requestCouchMode } from './navigation'
import './couch.css'

export function CouchSettingsPage() {
  const page = useRef<HTMLElement>(null)
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      page.current?.querySelector<HTMLElement>('[data-focus-default]')?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [])
  const { settings, pads, active, select, save, available } = useController()
  const { appearance, replace } = useAppearance()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pad = pads.find((p) => p.index === active)
  const bindings = JSON.parse(settings.bindingsJson) as number[]
  const update = async (operation: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (cause) {
      setError(metadataError(cause))
    } finally {
      setBusy(false)
    }
  }
  const rebind = (index: number) => {
    const next = [...bindings]
    let button = (next[index]! + 1) % 32
    while (next.includes(button) || (button >= 12 && button <= 15))
      button = (button + 1) % 32
    next[index] = button
    void update(() => save({ ...settings, bindingsJson: JSON.stringify(next) }))
  }
  return (
    <section ref={page} className="couch-settings">
      <h1>TV settings</h1>
      {error && <p role="alert">{error}</p>}
      <h2>Display</h2>
      <div className="couch-actions">
        <button
          data-focus-default
          aria-pressed={settings.startupFullscreen}
          disabled={busy}
          onClick={() =>
            void update(() =>
              save({
                ...settings,
                startupFullscreen: !settings.startupFullscreen,
              }),
            )
          }
        >
          Start in fullscreen: {settings.startupFullscreen ? 'On' : 'Off'}
        </button>
        <button onClick={() => requestCouchMode(false)}>
          Return to desktop
        </button>
      </div>
      <h2>Layout</h2>
      <div className="couch-actions">
        {(['spotlight', 'rows'] as const).map((layout) => (
          <button
            key={layout}
            disabled={busy}
            aria-pressed={(settings.tvLayout ?? null) === layout}
            onClick={() =>
              void update(() => save({ ...settings, tvLayout: layout }))
            }
          >
            Home: {layout === 'spotlight' ? 'Spotlight' : 'Rows'}
          </button>
        ))}
        {(['portrait', 'landscape'] as const).map((style) => (
          <button
            key={style}
            disabled={busy}
            aria-pressed={(settings.tvLibraryStyle ?? null) === style}
            onClick={() =>
              void update(() => save({ ...settings, tvLibraryStyle: style }))
            }
          >
            Library: {style === 'portrait' ? 'Portrait grid' : 'Landscape rows'}
          </button>
        ))}
        <button
          disabled={busy}
          aria-pressed={
            settings.tvLayout === null && settings.tvLibraryStyle === null
          }
          onClick={() =>
            void update(() =>
              save({ ...settings, tvLayout: null, tvLibraryStyle: null }),
            )
          }
        >
          Use the theme’s layouts
        </button>
      </div>
      <h2>Controllers</h2>
      <div className="couch-actions">
        <button
          disabled={busy}
          aria-pressed={settings.rumble}
          onClick={() =>
            void update(() => save({ ...settings, rumble: !settings.rumble }))
          }
        >
          Rumble: {settings.rumble ? 'On' : 'Off'}
        </button>
      </div>
      <p className="couch-note">
        Rumble is always off while a game runs and in performance mode. Xbox
        controllers rumble; DualShock 4 and DualSense only if Windows passes it
        on.
      </p>
      <h2>Theme</h2>
      <div className="couch-actions">
        {appearance.themes.map((theme) => (
          <button
            key={theme.id}
            disabled={busy}
            aria-pressed={appearance.activeThemeId === theme.id}
            onClick={() =>
              void update(async () =>
                replace(
                  await appearanceIpc.update({
                    themeId: theme.id,
                    libraryLayout: appearance.libraryLayout,
                    tileSize: appearance.tileSize,
                    reduceMotion: appearance.reduceMotion,
                  }),
                ),
              )
            }
          >
            {theme.name}
          </button>
        ))}
      </div>
      <button
        disabled={busy}
        aria-pressed={appearance.reduceMotion}
        onClick={() =>
          void update(async () =>
            replace(
              await appearanceIpc.update({
                themeId: appearance.activeThemeId,
                libraryLayout: appearance.libraryLayout,
                tileSize: appearance.tileSize,
                reduceMotion: !appearance.reduceMotion,
              }),
            ),
          )
        }
      >
        Reduce motion: {appearance.reduceMotion ? 'On' : 'Off'}
      </button>
      <h2>Controllers</h2>
      <p>
        {available
          ? 'Press a button to expose your controller to the browser. Standard mapping supports Xbox and compatible Sony/generic devices; model support depends on Windows and WebView2.'
          : 'Gamepad API is unavailable in this runtime. Keyboard controls remain available.'}
      </p>
      <div className="couch-source-list">
        {pads.map((p) => (
          <button
            key={p.index}
            aria-pressed={active === p.index}
            onClick={() => select(p.index)}
          >
            {p.id} · {p.mapping || 'unmapped'} ·{' '}
            {active === p.index ? 'Active' : 'Select'}
          </button>
        ))}
      </div>
      {!pads.length && (
        <p>No controller connected. Reconnection is automatic.</p>
      )}
      <p>Stick deadzone: {Math.round(settings.deadzone * 100)}%</p>
      <div className="couch-actions">
        <button
          disabled={busy || settings.deadzone <= 0.15}
          onClick={() =>
            void update(() =>
              save({
                ...settings,
                deadzone: Math.max(
                  0.15,
                  Math.round((settings.deadzone - 0.05) * 100) / 100,
                ),
              }),
            )
          }
        >
          Decrease deadzone
        </button>
        <button
          disabled={busy || settings.deadzone >= 0.75}
          onClick={() =>
            void update(() =>
              save({
                ...settings,
                deadzone: Math.min(
                  0.75,
                  Math.round((settings.deadzone + 0.05) * 100) / 100,
                ),
              }),
            )
          }
        >
          Increase deadzone
        </button>
      </div>
      <button
        disabled={busy}
        aria-pressed={settings.allowUnmapped}
        onClick={() =>
          void update(() =>
            save({ ...settings, allowUnmapped: !settings.allowUnmapped }),
          )
        }
      >
        Enable manually configured unmapped devices:{' '}
        {settings.allowUnmapped ? 'On' : 'Off'}
      </button>
      <h2>Button bindings</h2>
      <p>
        Select an action to cycle to the next unused button index (0–31). D-pad
        and left stick navigate. Use keyboard to recover from an unsuitable
        mapping.
      </p>
      <div className="couch-bindings">
        {buttonActions.map((action, i) => (
          <button key={action} disabled={busy} onClick={() => rebind(i)}>
            {action}: {buttonHint(pad, bindings[i]!)} (index {bindings[i]})
          </button>
        ))}
      </div>
      <button
        disabled={busy}
        onClick={() =>
          void update(() =>
            save({
              ...defaultCouchSettings,
              startupFullscreen: settings.startupFullscreen,
            }),
          )
        }
      >
        Reset controller defaults
      </button>
      <h2>Help</h2>
      <p>
        Arrows / D-pad: navigate · Enter / Confirm: select · Escape / Back: go
        back · F11: desktop/fullscreen · Menu: settings · Shoulder buttons:
        filters · Search: virtual keyboard.
      </p>
      <p>
        Input pauses while another application is focused. Return to SHADOW HUB
        normally; it will not steal focus from a game. Disconnecting a
        controller never closes a running game.
      </p>
    </section>
  )
}
