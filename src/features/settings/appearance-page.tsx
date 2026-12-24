import {
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  LaunchPreview,
  LaunchPreviewFull,
} from '@/features/launch/launch-preview'
import {
  LAUNCH_PREFS_KEY,
  useLaunchPrefs,
} from '@/features/launch/launch-prefs'
import { launchIpc, type LaunchStyle } from '@/lib/launch-ipc'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import {
  orderedThemes,
  useAppearance,
} from '@/features/appearance/appearance-context'
import {
  rememberThemeOrigin,
  replaceWithReveal,
} from '@/features/motion/pack-1'
import { TV_LAYOUTS, useTvSettings } from '@/features/tv/tv-data'
import {
  appearanceIpc,
  type AppearanceUpdate,
  type ThemeDefinition,
  type ThemeImportFile,
} from '@/lib/appearance-ipc'
import type { TvLayout, TvLibraryStyle } from '@/lib/couch-ipc'
import {
  defaultUiPreferences,
  type AuroraPalette,
  type GlassBackground,
  type GlassStrength,
} from '@/lib/ui-ipc'
import { cn } from '@/lib/utils'
import {
  Chip,
  Segmented,
  SettingRow,
  SettingsSection,
  Slider,
  Toggle,
} from './settings-controls'
import {
  OFF_HINT,
  followWindowsText,
  useWindowsAnimationsOff,
} from '@/features/motion/windows-animations'
import { useUiPreferences } from './ui-preferences'

/** Preview colours per theme (Batch E E1); custom themes use their own tokens. */
const PREVIEW: Record<
  string,
  { bg: string; side: string; acc: string; t2: string }
> = {
  obsidian: { bg: '#07080a', side: '#040405', acc: '#c6ff3d', t2: '#a9a7a2' },
  aurora: { bg: '#1d1d1f', side: '#161617', acc: '#0071e3', t2: '#aaaaaa' },
  studio: { bg: '#171715', side: '#121210', acc: '#5b8cff', t2: '#b8b09f' },
  glass: { bg: '#5a2f12', side: '#3b2210', acc: '#ffffff', t2: '#d8d4cf' },
}
/** Aurora's light palette (D61): the preview of the Aurora card when Silver is chosen. */
const SILVER_PREVIEW = {
  bg: '#f5f5f7',
  side: '#ebebf0',
  acc: '#0071e3',
  t2: '#68686d',
}
const BLURB: Record<string, string> = {
  obsidian: 'Near-black, lime and ice · default',
  aurora: 'Soft orbit · Graphite (dark) or Silver (light)',
  studio: 'Charcoal, sand and one electric blue',
  glass: 'Frosted panels over the game you are on',
}

type Motion = 'system' | 'on' | 'off'

/** Appearance (Batch E1 / E2): themes, TV mode's layouts, motion and performance. */
const LAUNCH_OPTIONS: readonly (readonly [LaunchStyle, string])[] = [
  ['hexfold', 'Hex Fold → Star Bloom'],
  ['warp', 'Star Warp'],
  ['off', 'Off'],
]

export function AppearancePage() {
  const { appearance, isError, replace } = useAppearance()
  const queryClient = useQueryClient()
  const launch = useLaunchPrefs()
  const launchStyle: LaunchStyle = launch.data?.style ?? 'hexfold'
  const launchSound = launch.data?.sound ?? true
  // The preview plays the option the pointer or focus is on, before it is chosen.
  const [launchPeek, setLaunchPeek] = useState<LaunchStyle | null>(null)
  const [launchFull, setLaunchFull] = useState(false)
  const peekLaunch = (target: EventTarget) => {
    const label = (target as HTMLElement).closest?.(
      '[role="radio"]',
    )?.textContent
    const found = LAUNCH_OPTIONS.find(([, name]) => name === label?.trim())
    setLaunchPeek(found ? found[0] : null)
  }
  const saveLaunch = (changes: { style?: LaunchStyle; sound?: boolean }) =>
    void launchIpc
      .save(changes.style ?? launchStyle, changes.sound ?? launchSound)
      .then(() => queryClient.invalidateQueries({ queryKey: LAUNCH_PREFS_KEY }))
  const ui = useUiPreferences()
  const tv = useTvSettings()
  const [importing, setImporting] = useState(false)
  const [tvError, setTvError] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: appearanceIpc.update,
    // D66 (1): a theme chosen on a card opens as a circle from that card.
    onSuccess: (next) => replaceWithReveal(replace, next),
  })
  const restore = useMutation({
    mutationFn: appearanceIpc.restoreDefaults,
    onSuccess: (next) => {
      replace(next)
      ui.update({ libraryTiles: defaultUiPreferences.libraryTiles })
    },
  })
  const update = (changes: Partial<AppearanceUpdate>) =>
    save.mutate({
      themeId: appearance.resolvedThemeId,
      libraryLayout: appearance.libraryLayout,
      tileSize: appearance.tileSize,
      reduceMotion: appearance.reduceMotion,
      ...changes,
    })
  const themeName =
    appearance.themes.find((theme) => theme.id === appearance.resolvedThemeId)
      ?.name ?? 'Obsidian'
  const defaults =
    appearance.resolvedThemeId === 'aurora'
      ? { layout: 'rows' as TvLayout, style: 'Landscape rows' }
      : appearance.resolvedThemeId === 'studio'
        ? { layout: 'inspector' as TvLayout, style: 'Portrait grid' }
        : { layout: 'spotlight' as TvLayout, style: 'Portrait grid' }
  const windowsOff = useWindowsAnimationsOff()
  const motion: Motion = appearance.reduceMotion
    ? 'on'
    : ui.preferences.motionIgnoreSystem
      ? 'off'
      : 'system'
  const setMotion = (next: Motion) => {
    if ((next === 'on') !== appearance.reduceMotion)
      update({ reduceMotion: next === 'on' })
    if ((next === 'off') !== ui.preferences.motionIgnoreSystem)
      ui.update({ motionIgnoreSystem: next === 'off' })
  }
  const saveTv = (changes: {
    tvLayout?: TvLayout
    tvLibraryStyle?: TvLibraryStyle
    backgroundTrailers?: boolean
  }) => {
    setTvError(null)
    tv.save(changes).catch(() =>
      setTvError('That Shadow Mode setting could not be saved. Try again.'),
    )
  }

  return (
    <>
      {isError ? (
        <p className="sh-set-error" role="alert">
          Your appearance settings could not be read. Obsidian is in use for
          now.
        </p>
      ) : null}
      {appearance.fellBack ? (
        <p className="sh-set-error" role="status">
          The saved theme is missing or damaged, so Obsidian is in use. Choose a
          theme to keep.
        </p>
      ) : null}
      {appearance.warnings.map((warning) => (
        <p className="sh-set-error" role="status" key={warning}>
          {warning}
        </p>
      ))}

      <SettingsSection title="Theme" plain>
        <div className="sh-set-themes" role="radiogroup" aria-label="Theme">
          {orderedThemes(appearance.themes).map((theme) => (
            <ThemeCard
              key={theme.id}
              theme={theme}
              selected={theme.id === appearance.resolvedThemeId}
              palette={ui.preferences.auroraPalette}
              disabled={save.isPending}
              // D59: the library is the cover grid in every theme; choosing a theme never changes it.
              onSelect={() => update({ themeId: theme.id })}
            />
          ))}
        </div>
        <button
          type="button"
          className="sh-set-link sh-set-themes__import"
          onClick={() => setImporting(true)}
        >
          Import a custom theme…
        </button>
        {save.isError ? (
          <p className="sh-set-error" role="alert">
            {message(save.error, 'The theme could not be changed. Try again.')}
          </p>
        ) : null}
      </SettingsSection>

      {appearance.resolvedThemeId === 'aurora' ? (
        <SettingsSection title="Aurora">
          <SettingRow
            title="Palette"
            description="Graphite is dark; Silver is light, with the same soft layout."
          >
            <Segmented
              label="Aurora palette"
              value={ui.preferences.auroraPalette}
              options={[
                ['graphite', 'Graphite'],
                ['silver', 'Silver'],
              ]}
              onChange={(palette) =>
                ui.update({ auroraPalette: palette as AuroraPalette })
              }
            />
          </SettingRow>
        </SettingsSection>
      ) : null}

      {appearance.resolvedThemeId === 'studio' ? (
        <SettingsSection title="Studio">
          <SettingRow
            title="Library view"
            description="Tracks lists your games as a sortable list; Grid shows the covers."
          >
            <Segmented
              label="Library view"
              value={
                appearance.libraryLayout === 'cover_grid' ? 'grid' : 'tracks'
              }
              options={[
                ['tracks', 'Tracks'],
                ['grid', 'Grid'],
              ]}
              onChange={(view) =>
                update({
                  libraryLayout:
                    view === 'grid' ? 'cover_grid' : 'detailed_list',
                })
              }
            />
          </SettingRow>
          <SettingRow
            title="Sidebar"
            description="The slim rail opens over the page when you point at it. Pinned keeps the full sidebar open."
          >
            <Segmented
              label="Sidebar"
              value={ui.preferences.sidebarPinned ? 'pinned' : 'rail'}
              options={[
                ['rail', 'Rail'],
                ['pinned', 'Pinned open'],
              ]}
              onChange={(mode) =>
                ui.update({ sidebarPinned: mode === 'pinned' })
              }
            />
          </SettingRow>
          <SettingRow
            id="player-bar"
            title="Player bar"
            description="The last game you played, Play, your progress through the story and your saves, along the bottom."
          >
            <Toggle
              label="Player bar"
              describedBy="player-bar-desc"
              checked={ui.preferences.playerBar}
              onChange={(on) => ui.update({ playerBar: on })}
            />
          </SettingRow>
        </SettingsSection>
      ) : null}

      {appearance.resolvedThemeId === 'glass' ? (
        <SettingsSection title="Glass">
          <SettingRow
            title="Background"
            description="Game art: the game you are on, blurred. My desktop: your wallpaper through the window (Windows 11)."
          >
            <Segmented
              label="Glass background"
              value={ui.preferences.glassBackground}
              options={[
                ['art', 'Game art'],
                ['desktop', 'My desktop'],
              ]}
              onChange={(background) =>
                ui.update({ glassBackground: background as GlassBackground })
              }
            />
          </SettingRow>
          <SettingRow
            title="Glass strength"
            description="How much of the background shows through. Stronger = more colour, Calm = easier reading."
          >
            <Segmented
              label="Glass strength"
              value={ui.preferences.glassStrength}
              options={[
                ['calm', 'Calm'],
                ['strong', 'Strong'],
              ]}
              onChange={(strength) =>
                ui.update({ glassStrength: strength as GlassStrength })
              }
            />
          </SettingRow>
          <SettingRow
            title="In Shadow Mode"
            description="Shadow Mode is full screen, so it always uses the game’s art."
          >
            <span className="sh-set-note">Game art</span>
          </SettingRow>
          <SettingRow
            title="Performance mode"
            description="On older PCs, in performance mode, while a game runs or with software rendering, Glass turns into solid panels with the same layout."
          >
            <span className="sh-set-note">Follows Performance mode</span>
          </SettingRow>
          {ui.preferences.glassBackground === 'desktop' ? (
            <p className="sh-set-note" role="note">
              My desktop shows your wallpaper through the window. Calm is Mica
              Alt: the wallpaper’s colour only. Strong is Acrylic: more colour,
              and the windows behind it show, blurred. When the window is not
              the active one, the wallpaper’s own colour stays. Where Windows
              refuses it, or in performance mode, it is a solid tint.
            </p>
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection title="Games">
        <SettingRow
          id="game-logos"
          title="Show game logos instead of names"
          description="On a game’s page and in the library’s side panel. A game without a logo keeps its name."
        >
          <Toggle
            label="Show game logos instead of names"
            describedBy="game-logos-desc"
            checked={ui.preferences.gameLogos}
            onChange={(on) => ui.update({ gameLogos: on })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Shadow Mode">
        <SettingRow
          stacked
          title="Home layout"
          description={`How the Home screen presents your games. ${themeName} starts with ${TV_LAYOUTS.find(([id]) => id === defaults.layout)![1]}; any layout works with any theme.`}
        >
          <LayoutPicker
            value={tv.layout}
            themeDefault={defaults.layout}
            onChange={(layout) => saveTv({ tvLayout: layout })}
          />
        </SettingRow>
        <SettingRow
          title="Library style"
          description={`How the Library tab lists your games. ${themeName} starts with ${defaults.style}.`}
        >
          <Segmented
            label="Library style"
            value={tv.libraryStyle}
            options={[
              ['portrait', 'Portrait grid'],
              ['landscape', 'Landscape rows'],
            ]}
            onChange={(style) => saveTv({ tvLibraryStyle: style })}
          />
        </SettingRow>
        <SettingRow
          id="background-trailers"
          title="Play trailers in the background"
          description="After a moment on a game, its trailer plays behind it without sound. Never with Reduce motion or while a game runs."
        >
          <Toggle
            label="Play trailers in the background"
            describedBy="background-trailers-desc"
            checked={tv.settings.backgroundTrailers}
            onChange={(on) => saveTv({ backgroundTrailers: on })}
          />
        </SettingRow>
        <SettingRow
          id="open-details-first"
          title="Open details first"
          description="Pressing A on a game opens its details. Press X to play directly."
        >
          <Toggle
            label="Open details first"
            describedBy="open-details-first-desc"
            checked={ui.preferences.openDetailsFirst}
            onChange={(on) => ui.update({ openDetailsFirst: on })}
          />
        </SettingRow>
      </SettingsSection>
      {tvError ? (
        <p className="sh-set-error" role="alert">
          {tvError}
        </p>
      ) : null}

      <SettingsSection title="Motion and performance">
        <SettingRow
          title="Reduce motion"
          description={
            <>
              Movement is replaced by instant changes. Nothing is hidden. Off,
              the default, plays every animation.
              <span className="sh-set-motion-status">
                {followWindowsText(windowsOff)}. {OFF_HINT}
              </span>
            </>
          }
        >
          <Segmented
            label="Reduce motion"
            value={motion}
            options={[
              ['system', 'Follow Windows'],
              ['on', 'On'],
              ['off', 'Off'],
            ]}
            onChange={setMotion}
          />
        </SettingRow>
        <SettingRow
          id="launch-animation"
          title="Launch animation"
          description="What plays when SHADOW HUB starts, with your own covers. Any key or click skips it. Reduce motion shows the logo only; Performance mode a lighter one. The first launch of all plays the intro."
        >
          <div
            className="sh-launch-pick"
            onFocusCapture={(event) => peekLaunch(event.target)}
            onMouseOver={(event) => peekLaunch(event.target)}
            onMouseLeave={() => setLaunchPeek(null)}
            onBlurCapture={() => setLaunchPeek(null)}
          >
            <Segmented
              label="Launch animation"
              value={launchStyle}
              options={LAUNCH_OPTIONS}
              onChange={(value) => saveLaunch({ style: value })}
            />
          </div>
        </SettingRow>
        <div className="sh-launch-preview">
          <LaunchPreview style={launchPeek ?? launchStyle} />
          {launchStyle === 'off' && !launchPeek ? null : (
            <Button variant="secondary" onClick={() => setLaunchFull(true)}>
              Full screen preview
            </Button>
          )}
        </div>
        {launchFull ? (
          <LaunchPreviewFull
            style={launchPeek ?? launchStyle}
            onClose={() => setLaunchFull(false)}
          />
        ) : null}
        <SettingRow
          id="launch-sound"
          title="Launch sound"
          description="A short sound with the launch animation. Off when Sound is off, while a game runs, when the app starts minimized or with Windows, and when the launch animation is off."
        >
          <Toggle
            label="Launch sound"
            checked={launchSound}
            disabled={launchStyle === 'off'}
            onChange={(on) => saveLaunch({ sound: on })}
          />
        </SettingRow>
        <SettingRow
          id="performance-mode"
          title="Performance mode"
          description="No animations, lighter artwork. Suggested on PCs with 4 GB of RAM or less."
        >
          <Toggle
            label="Performance mode"
            describedBy="performance-mode-desc"
            checked={ui.preferences.performanceMode}
            onChange={(on) => ui.update({ performanceMode: on })}
          />
        </SettingRow>
      </SettingsSection>
      {ui.saveError ? (
        <p className="sh-set-error" role="alert">
          {ui.saveError}
        </p>
      ) : null}

      {/* Kept from the earlier Appearance settings: not on the board, still used. */}
      <SettingsSection title="Desktop library">
        <SettingRow
          title="Library"
          description="Clean shows the cover art alone. Detailed adds a slim strip under each cover with the time played and your achievements. Shadow Mode follows the same choice."
        >
          <Segmented
            label="Library tiles"
            value={ui.preferences.libraryTiles}
            options={[
              ['clean', 'Clean'],
              ['detailed', 'Detailed'],
            ]}
            onChange={(value) => ui.update({ libraryTiles: value })}
          />
        </SettingRow>
        <SettingRow
          title="Cover size"
          description="How wide each cover is in the desktop Library's grid."
        >
          <Slider
            label="Cover size"
            value={appearance.tileSize}
            min={120}
            max={280}
            step={8}
            format={(value) => `${value} px`}
            disabled={save.isPending}
            onChange={(value) => update({ tileSize: value })}
          />
        </SettingRow>
        <SettingRow
          title="Restore appearance defaults"
          description="Obsidian, the cover grid with Detailed covers, and the standard cover size."
        >
          <Button
            variant="secondary"
            busy={restore.isPending}
            busyLabel="Restoring…"
            onClick={() => restore.mutate()}
          >
            Restore defaults
          </Button>
        </SettingRow>
      </SettingsSection>
      {restore.isError ? (
        <p className="sh-set-error" role="alert">
          The defaults could not be restored. Try again.
        </p>
      ) : null}

      {importing ? (
        <CustomThemesDialog onClose={() => setImporting(false)} />
      ) : null}
    </>
  )
}

/** One theme as a card with a small preview (Appearance, and the welcome's Make it yours). */
export function ThemeCard({
  theme,
  selected,
  disabled,
  onSelect,
  palette = 'graphite',
}: {
  theme: ThemeDefinition
  selected: boolean
  disabled: boolean
  onSelect: () => void
  /** Aurora's palette, for its preview. */
  palette?: AuroraPalette
}) {
  const colors = (theme.id === 'aurora' && palette === 'silver'
    ? SILVER_PREVIEW
    : PREVIEW[theme.id]) ?? {
    bg: theme.tokens['--sh-background'] ?? PREVIEW.obsidian!.bg,
    side: theme.tokens['--sh-sunk'] ?? PREVIEW.obsidian!.side,
    acc: theme.tokens['--sh-accent'] ?? PREVIEW.obsidian!.acc,
    t2: theme.tokens['--sh-text-2'] ?? PREVIEW.obsidian!.t2,
  }
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      className={cn('sh-set-card', selected && 'sh-set-card--on')}
      onClick={(event) => {
        rememberThemeOrigin(event)
        onSelect()
      }}
    >
      <span
        className="sh-set-preview"
        aria-hidden="true"
        style={
          {
            '--pv-bg': colors.bg,
            '--pv-side': colors.side,
            '--pv-acc': colors.acc,
            '--pv-t2': colors.t2,
          } as CSSProperties
        }
      >
        <span className="sh-set-preview__side">
          <i className="sh-set-preview__brand" />
          <i />
          <i />
          <i className="sh-set-preview__short" />
        </span>
        <span className="sh-set-preview__main">
          <span className="sh-set-preview__bar">
            <i />
            <i className="sh-set-preview__pill" />
          </span>
          {[0, 1].map((row) => (
            <span className="sh-set-preview__row" key={row}>
              <b style={{ background: '#7c2d12' }} />
              <b style={{ background: '#3b0764' }} />
              <b style={{ background: '#1e1b4b' }} />
              <b style={{ background: '#1f3a2c' }} />
            </span>
          ))}
        </span>
      </span>
      <span className="sh-set-card__head">
        <span className="sh-set-card__name">{theme.name}</span>
        {selected ? <Chip accent>IN USE</Chip> : null}
      </span>
      <span className="sh-set-card__blurb">
        {BLURB[theme.id] ??
          (theme.description ||
            `${theme.author || 'Custom theme'} · v${theme.version}`)}
      </span>
    </button>
  )
}

/** Block positions of the five layout thumbnails (Batch E1), [left, top, width, height, accent]. */
const SHAPES: Record<TvLayout, [number, number, number, number, boolean?][]> = {
  spotlight: [
    [8, 10, 60, 8],
    [8, 22, 40, 5],
    [8, 44, 24, 26, true],
    ...[34, 60, 86, 112].map((left): [number, number, number, number] => [
      left,
      44,
      22,
      26,
    ]),
  ],
  rows: [8, 32, 56].flatMap((top) =>
    [8, 32, 56, 80, 104].map(
      (left): [number, number, number, number, boolean] => [
        left,
        top,
        20,
        18,
        left === 8 && top === 8,
      ],
    ),
  ),
  inspector: [
    ...[8, 21, 34, 47, 60].map(
      (top): [number, number, number, number, boolean] => [
        8,
        top,
        52,
        8,
        top === 21,
      ],
    ),
    [70, 8, 56, 62],
  ],
  shelf: [
    ...[6, 42].flatMap((top) =>
      [10, 32, 54, 76, 98].map(
        (left): [number, number, number, number, boolean] => [
          left,
          top,
          16,
          26,
          left === 32 && top === 6,
        ],
      ),
    ),
    [6, 33, 122, 2],
    [6, 69, 122, 2],
  ],
  wall: [6, 29, 52].flatMap((top) =>
    [6, 23, 40, 57, 74, 91, 108].map(
      (left): [number, number, number, number, boolean] => [
        left,
        top,
        14,
        20,
        left === 40 && top === 29,
      ],
    ),
  ),
}

function LayoutPicker({
  value,
  themeDefault,
  onChange,
}: {
  value: TvLayout
  themeDefault: TvLayout
  onChange: (layout: TvLayout) => void
}) {
  const group = useRef<HTMLDivElement>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const at = TV_LAYOUTS.findIndex(([id]) => id === value)
    onChange(
      TV_LAYOUTS[(at + step + TV_LAYOUTS.length) % TV_LAYOUTS.length]![0],
    )
    requestAnimationFrame(() =>
      group.current
        ?.querySelector<HTMLElement>('[aria-checked="true"]')
        ?.focus(),
    )
  }
  return (
    <div
      ref={group}
      className="sh-set-thumbs"
      role="radiogroup"
      aria-label="Home layout"
      onKeyDown={onKeyDown}
    >
      {TV_LAYOUTS.map(([id, name]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={id === value}
          tabIndex={id === value ? 0 : -1}
          className={cn('sh-set-thumb', id === value && 'sh-set-thumb--on')}
          onClick={() => onChange(id)}
        >
          <span className="sh-set-thumb__sketch" aria-hidden="true">
            {SHAPES[id].map(([left, top, width, height, accent], index) => (
              <i
                key={index}
                className={accent ? 'sh-set-thumb__accent' : undefined}
                style={{ left, top, width, height }}
              />
            ))}
          </span>
          <span className="sh-set-thumb__name">
            {name}
            {id === themeDefault ? <span>default</span> : null}
          </span>
        </button>
      ))}
    </div>
  )
}

/** Import a custom theme folder and remove custom themes (the earlier controls, in a dialog). */
function CustomThemesDialog({ onClose }: { onClose: () => void }) {
  const { appearance, replace } = useAppearance()
  const folder = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [removing, setRemoving] = useState<ThemeDefinition | null>(null)
  const install = useMutation({
    mutationFn: appearanceIpc.importTheme,
    onSuccess: (next) => {
      replace(next)
      setNotice('Theme installed. Choose it under Theme to use it.')
      if (folder.current) folder.current.value = ''
    },
  })
  const remove = useMutation({
    mutationFn: appearanceIpc.removeTheme,
    onSuccess: (next) => {
      setRemoving(null)
      replace(next)
    },
  })
  const custom = appearance.themes.filter((theme) => !theme.builtin)
  const importFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    setNotice(null)
    install.reset()
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) return
    try {
      install.mutate(await Promise.all(files.map(encodeThemeFile)))
    } catch {
      setNotice('The theme files could not be read.')
    }
  }
  if (removing)
    return (
      <ModalDialog
        open
        title={`Remove ${removing.name}?`}
        description="It is deleted from this PC's data folder. This cannot be undone."
        onCancel={() => setRemoving(null)}
        actions={
          <>
            <Button
              variant="ghost"
              data-safe-choice
              onClick={() => setRemoving(null)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              busy={remove.isPending}
              busyLabel="Removing…"
              onClick={() => remove.mutate(removing.id)}
            >
              Remove
            </Button>
          </>
        }
      >
        {remove.isError ? (
          <p className="sh-set-error" role="alert">
            {message(remove.error, 'The theme could not be removed.')}
          </p>
        ) : null}
      </ModalDialog>
    )
  return (
    <ModalDialog
      open
      title="Custom themes"
      description="Import a folder with theme.json, an optional theme.css and its own images. Remote styles and scripts are refused."
      onCancel={onClose}
      actions={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="sh-set-actions">
        <label className="sh-btn sh-btn--secondary sh-set-file">
          <span className="sh-btn__label">Choose a theme folder…</span>
          <input
            ref={folder}
            className="sr-only"
            type="file"
            multiple
            onChange={(event) => void importFiles(event)}
            {...({ webkitdirectory: '' } as Record<string, string>)}
          />
        </label>
      </div>
      {notice ? (
        <p className="sh-set-note" role="status">
          {notice}
        </p>
      ) : null}
      {install.isError ? (
        <p className="sh-set-error" role="alert">
          {message(install.error, 'The theme could not be installed.')}
        </p>
      ) : null}
      {custom.length ? (
        <ul className="sh-set-list" aria-label="Installed custom themes">
          {custom.map((theme) => (
            <li key={theme.id}>
              <span>
                {theme.name}
                <span className="sh-set-note">
                  {' '}
                  {theme.author || 'Unknown author'} · v{theme.version}
                </span>
              </span>
              <Button variant="ghost" onClick={() => setRemoving(theme)}>
                Remove…
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sh-set-note">No custom themes yet.</p>
      )}
    </ModalDialog>
  )
}

async function encodeThemeFile(file: File): Promise<ThemeImportFile> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768))
  }
  return {
    path: file.webkitRelativePath || file.name,
    contentsBase64: btoa(binary),
  }
}

function message(error: unknown, fallback: string) {
  return typeof error === 'string' && error.length > 0 ? error : fallback
}
