import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { slideSettingsPage } from '@/features/motion/pack-3'
import { playSound } from '@/features/sound/engine'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ActionKey } from '@/components/controller/action-key'
import { useActionKeys } from '@/components/controller/action-keys'
import { PadKey } from '@/components/controller/pad-key'
import {
  orderedThemes,
  useAppearance,
} from '@/features/appearance/appearance-context'
import { useController } from '@/features/controller/controller-context'
import { hintGlyphs, useHintStyle } from '@/features/controller/hint-style'
import { buttonActions, buttonHint } from '@/features/controller/input'
import { padName, type PadButton } from '@/features/controller/pad-info'
import { usePressed } from '@/features/controller/use-pressed'
import { requestCouchMode } from '@/features/couch/navigation'
import { useUiPreferences } from '@/features/settings/ui-preferences'
import { appIpc } from '@/lib/app-ipc'
import { appearanceIpc } from '@/lib/appearance-ipc'
import { defaultCouchSettings, type TvLayout } from '@/lib/couch-ipc'
import type {
  AuroraPalette,
  GlassStrength,
  HintStyle,
  LaunchWindow,
  SoundWhere,
} from '@/lib/ui-ipc'
import { cn } from '@/lib/utils'
import { TV_LAYOUTS, useTvDefaults, useTvSettings } from './tv-data'
import {
  OFF_HINT,
  followWindowsText,
  useWindowsAnimationsOff,
} from '@/features/motion/windows-animations'
import { TvHints, type TvHint } from './tv-hints'
import {
  LAUNCH_PREFS_KEY,
  useLaunchPrefs,
} from '@/features/launch/launch-prefs'
import { launchIpc, type LaunchStyle } from '@/lib/launch-ipc'
import { FullPreview, PreviewCard } from './tv-preview-card'
import { PREVIEW_CATEGORIES, previewedFor } from './tv-preview-model'
import './tv-settings.css'

type Values = readonly (readonly [string, string])[]
type Control =
  | {
      kind: 'choice'
      values: Values
      value: string
      set: (value: string) => void
      wrap?: boolean
    }
  | { kind: 'switch'; on: boolean; set: (on: boolean) => void }
  | { kind: 'pick'; chosen: boolean; note?: string; select: () => void }
  | { kind: 'action'; run: () => void; value?: string }
  | { kind: 'info'; value: string }

/** What the two buttons do on a game; the keyboard has only the first. */
function OpenOrPlay() {
  const { pad } = useActionKeys()
  return (
    <>
      <ActionKey action="confirm" /> opens details
      {pad ? (
        <>
          ; <ActionKey action="options" /> plays directly
        </>
      ) : null}
      .
    </>
  )
}

function TopBarWords() {
  const { pad } = useActionKeys()
  return (
    <>
      The default for every theme. A row of icons in the middle of the screen.{' '}
      {pad ? (
        <>
          <ActionKey action="pageUp" /> and <ActionKey action="pageDown" />{' '}
          bring
        </>
      ) : (
        'Going up from the first row brings'
      )}{' '}
      it in; it folds away while you move between games.
    </>
  )
}

interface TvRow {
  id: string
  title: ReactNode
  description?: ReactNode
  control: Control
}

interface TvCategory {
  id: string
  label: string
  icon: string
  /** The current value in a few words, for Aurora's cards (T3). */
  summary: string
  rows: TvRow[]
  extra?: ReactNode
}

const MOTION: Values = [
  ['system', 'Follow Windows'],
  ['on', 'On'],
  ['off', 'Off'],
]
const HINTS: Values = [
  ['auto', 'Automatic'],
  ['xbox', 'Xbox letters'],
  ['playstation', 'PlayStation shapes'],
  ['keyboard', 'Keyboard keys'],
]
const WINDOW: Values = [
  ['stay', 'Stay open'],
  ['minimize', 'Minimize'],
]
const STYLES: Values = [
  ['portrait', 'Portrait grid'],
  ['landscape', 'Landscape rows'],
]
const percent = (from: number, to: number, step: number): Values =>
  Array.from({ length: (to - from) / step + 1 }, (_, i) => {
    const value = String(from + i * step)
    return [value, `${value}%`] as const
  })

function step(control: Extract<Control, { kind: 'choice' }>, by: 1 | -1) {
  const at = control.values.findIndex(([id]) => id === control.value)
  let next = at + by
  if (control.wrap === false)
    next = Math.max(0, Math.min(control.values.length - 1, next))
  else next = (next + control.values.length) % control.values.length
  if (next !== at) control.set(control.values[next]![0])
}

/** Every TV setting, grouped as the board's categories (T1), with the stored values. */
function useCategories(
  onError: (message: string | null) => void,
  /** Just before another theme is drawn: where the page is scrolled to can still be read. */
  beforeTheme: () => void,
): TvCategory[] {
  const { appearance, replace } = useAppearance()
  const tv = useTvSettings()
  const defaults = useTvDefaults()
  const ui = useUiPreferences()
  const { pads, active, settings, save } = useController()
  const pad = pads.find((candidate) => candidate.index === active)
  const about = useQuery({
    queryKey: ['app', 'about'],
    queryFn: appIpc.about,
    staleTime: Infinity,
    retry: false,
  })
  const fail = (message: string) => () => onError(message)
  const queryClient = useQueryClient()
  const launch = useLaunchPrefs()
  const launchStyle: LaunchStyle = launch.data?.style ?? 'hexfold'
  const launchSound = launch.data?.sound ?? true
  const saveLaunch = (changes: { style?: LaunchStyle; sound?: boolean }) => {
    onError(null)
    launchIpc
      .save(changes.style ?? launchStyle, changes.sound ?? launchSound)
      .then(() => queryClient.invalidateQueries({ queryKey: LAUNCH_PREFS_KEY }))
      .catch(fail('That setting could not be saved. Try again.'))
  }
  const saveCouch = (changes: Partial<typeof settings>) => {
    onError(null)
    save({ ...settings, ...changes }).catch(
      fail('That setting could not be saved. Try again.'),
    )
  }
  const saveTv = (changes: {
    tvLayout?: TvLayout
    tvLibraryStyle?: 'portrait' | 'landscape'
    tvTopBar?: 'icons' | 'tabs'
    tvLandscapeFocus?: boolean
  }) => {
    onError(null)
    tv.save(changes).catch(fail('That setting could not be saved. Try again.'))
  }
  const updateAppearance = (changes: {
    themeId?: string
    reduceMotion?: boolean
  }) => {
    onError(null)
    appearanceIpc
      .update({
        themeId: appearance.resolvedThemeId,
        libraryLayout: appearance.libraryLayout,
        tileSize: appearance.tileSize,
        reduceMotion: appearance.reduceMotion,
        ...changes,
      })
      .then((next) => {
        beforeTheme()
        replace(next)
      })
      .catch(fail('The theme could not be changed. Try again.'))
  }
  const windowsOff = useWindowsAnimationsOff()
  const motion = appearance.reduceMotion
    ? 'on'
    : ui.preferences.motionIgnoreSystem
      ? 'off'
      : 'system'
  const setMotion = (next: string) => {
    if ((next === 'on') !== appearance.reduceMotion)
      updateAppearance({ reduceMotion: next === 'on' })
    if ((next === 'off') !== ui.preferences.motionIgnoreSystem)
      ui.update({ motionIgnoreSystem: next === 'off' })
  }
  const label = (values: Values, value: string) =>
    values.find(([id]) => id === value)?.[1] ?? value
  const layoutName = label(TV_LAYOUTS, tv.layout)
  const themes: Values = orderedThemes(appearance.themes).map(
    (theme) => [theme.id, theme.name] as const,
  )
  const themeName = label(themes, appearance.resolvedThemeId)
  const bindings = JSON.parse(settings.bindingsJson) as number[]
  const rebind = (index: number) => {
    const next = [...bindings]
    let button = (next[index]! + 1) % 32
    while (next.includes(button) || (button >= 12 && button <= 15))
      button = (button + 1) % 32
    next[index] = button
    saveCouch({ bindingsJson: JSON.stringify(next) })
  }
  const {
    soundEnabled,
    soundVolume,
    soundWhere,
    launchWindowTv,
    launchWindowDesktop,
  } = ui.preferences

  const appearanceRows: TvRow[] = [
    {
      id: 'theme',
      title: 'Theme',
      description: 'Changes colours and the whole Shadow Mode style.',
      control: {
        kind: 'choice',
        values: themes,
        value: appearance.resolvedThemeId,
        set: (id) => updateAppearance({ themeId: id }),
      },
    },
    ...(appearance.resolvedThemeId === 'aurora'
      ? [
          {
            id: 'palette',
            title: 'Aurora palette',
            description: 'Graphite is dark; Silver is light.',
            control: {
              kind: 'choice' as const,
              values: [
                ['graphite', 'Graphite'],
                ['silver', 'Silver'],
              ] as const,
              value: ui.preferences.auroraPalette,
              set: (id: string) =>
                ui.update({ auroraPalette: id as AuroraPalette }),
            },
          },
        ]
      : []),
    ...(appearance.resolvedThemeId === 'glass'
      ? [
          {
            id: 'glass-strength',
            title: 'Glass strength',
            description:
              'How much of the game’s art shows through. Shadow Mode always uses the game’s art.',
            control: {
              kind: 'choice' as const,
              values: [
                ['calm', 'Calm'],
                ['strong', 'Strong'],
              ] as const,
              value: ui.preferences.glassStrength,
              set: (id: string) =>
                ui.update({ glassStrength: id as GlassStrength }),
            },
          },
        ]
      : []),
    {
      id: 'layout',
      title: 'Home layout',
      description: 'How Home presents your games.',
      control: {
        kind: 'choice',
        values: TV_LAYOUTS,
        value: tv.layout,
        set: (id) => saveTv({ tvLayout: id as TvLayout }),
      },
    },
    {
      id: 'style',
      title: 'Library style',
      description: 'How the Library tab lists games.',
      control: {
        kind: 'choice',
        values: STYLES,
        value: tv.libraryStyle,
        set: (id) => saveTv({ tvLibraryStyle: id as 'portrait' | 'landscape' }),
      },
    },
    {
      id: 'details-first',
      title: 'Open details first',
      description: <OpenOrPlay />,
      control: {
        kind: 'switch',
        on: ui.preferences.openDetailsFirst,
        set: (on) => ui.update({ openDetailsFirst: on }),
      },
    },
    {
      id: 'motion',
      title: 'Reduce motion',
      description: `Instant changes instead of movement. Off, the default, plays every animation. ${followWindowsText(windowsOff)}. ${OFF_HINT}`,
      control: {
        kind: 'choice',
        values: MOTION,
        value: motion,
        set: setMotion,
      },
    },
    {
      id: 'performance',
      title: 'Performance mode',
      description: 'For older PCs: no animations, lighter art.',
      control: {
        kind: 'switch',
        on: ui.preferences.performanceMode,
        set: (on) => ui.update({ performanceMode: on }),
      },
    },
  ]
  const gamesRows: TvRow[] = [
    {
      id: 'launch-tv',
      title: 'When a game starts',
      description: 'Shadow Mode minimizes so the game has the screen.',
      control: {
        kind: 'choice',
        values: WINDOW,
        value: launchWindowTv,
        set: (id) => ui.update({ launchWindowTv: id as LaunchWindow }),
      },
    },
    {
      id: 'launch-desktop',
      title: 'On the desktop',
      description: 'What the window does there when a game starts.',
      control: {
        kind: 'choice',
        values: WINDOW,
        value: launchWindowDesktop,
        set: (id) => ui.update({ launchWindowDesktop: id as LaunchWindow }),
      },
    },
    {
      id: 'start-tv',
      title: 'Start in Shadow Mode',
      description: 'SHADOW HUB opens fullscreen in Shadow Mode.',
      control: {
        kind: 'switch',
        on: settings.startupFullscreen,
        set: (on) => saveCouch({ startupFullscreen: on }),
      },
    },
  ]
  const systemRows: TvRow[] = [
    {
      id: 'desktop',
      title: 'Back to desktop mode',
      description: 'F11 switches too.',
      control: { kind: 'action', run: () => requestCouchMode(false) },
    },
    {
      id: 'version',
      title: 'Version',
      control: { kind: 'info', value: about.data?.version ?? '…' },
    },
  ]
  const glyphs = hintGlyphs(pad, useHintStyle())

  return [
    {
      id: 'appearance',
      label: 'Appearance',
      icon: '◐',
      summary: `${themeName} · ${layoutName}`,
      rows: appearanceRows,
    },
    {
      id: 'theme',
      label: 'Theme',
      icon: '◑',
      summary: themeName,
      rows: themes.map(([id, name]) => ({
        id: `theme-${id}`,
        title: name,
        control: {
          kind: 'pick' as const,
          chosen: id === appearance.resolvedThemeId,
          select: () => updateAppearance({ themeId: id }),
        },
      })),
    },
    {
      id: 'launch',
      label: 'Launch animation',
      icon: '✦',
      summary: LAUNCH_NAMES[launchStyle],
      rows: [
        ...LAUNCH_STYLES.map(([id, name]) => ({
          id: `launch-${id}`,
          title: name,
          control: {
            kind: 'pick' as const,
            chosen: id === launchStyle,
            note: id === 'hexfold' ? 'default' : undefined,
            select: () => saveLaunch({ style: id }),
          },
        })),
        {
          id: 'launch-sound',
          title: 'Launch sound',
          description: 'The sound that plays with the launch animation.',
          control: {
            kind: 'switch' as const,
            on: launchSound,
            set: (on: boolean) => saveLaunch({ sound: on }),
          },
        },
      ],
    },
    {
      id: 'layout',
      label: 'Home layout',
      icon: '▦',
      summary: layoutName,
      rows: TV_LAYOUTS.flatMap(([id, name]): TvRow[] =>
        id === 'spotlight'
          ? [
              {
                id: 'layout-spotlight',
                title: name,
                description: 'Every game stays a portrait cover.',
                control: {
                  kind: 'pick' as const,
                  chosen: tv.layout === 'spotlight' && !tv.landscapeFocus,
                  select: () =>
                    saveTv({ tvLayout: 'spotlight', tvLandscapeFocus: false }),
                },
              },
              {
                id: 'layout-spotlight-landscape',
                title: 'Spotlight · landscape focus',
                description:
                  'The focused game opens to a landscape picture of its own background.',
                control: {
                  kind: 'pick' as const,
                  chosen: tv.layout === 'spotlight' && tv.landscapeFocus,
                  note: defaults.layout === 'spotlight' ? 'default' : undefined,
                  select: () =>
                    saveTv({ tvLayout: 'spotlight', tvLandscapeFocus: true }),
                },
              },
            ]
          : [
              {
                id: `layout-${id}`,
                title: name,
                control: {
                  kind: 'pick' as const,
                  chosen: id === tv.layout,
                  note: id === defaults.layout ? 'default' : undefined,
                  select: () => saveTv({ tvLayout: id }),
                },
              },
            ],
      ).concat({
        id: 'background-trailers',
        title: 'Play trailers in the background',
        description: 'After a moment on a game, without sound.',
        control: {
          kind: 'switch',
          on: settings.backgroundTrailers,
          set: (on) => saveCouch({ backgroundTrailers: on }),
        },
      }),
    },
    {
      id: 'topbar',
      label: 'Top bar',
      icon: '▭',
      summary: tv.topBar === 'icons' ? 'Centred icon bar' : 'Text tabs',
      rows: [
        ['icons', 'Centred icon bar'],
        ['tabs', 'Text tabs'],
      ].map(([id, name]) => ({
        id: `topbar-${id}`,
        title: name!,
        description:
          id === 'icons' ? (
            <TopBarWords />
          ) : (
            'The tabs along the top, always there, with their names.'
          ),
        control: {
          kind: 'pick' as const,
          chosen: id === tv.topBar,
          note: id === defaults.topBar ? 'default' : undefined,
          select: () => saveTv({ tvTopBar: id as 'icons' | 'tabs' }),
        },
      })),
    },
    {
      id: 'style',
      label: 'Library style',
      icon: '▤',
      summary: label(STYLES, tv.libraryStyle),
      rows: STYLES.map(([id, name]) => ({
        id: `style-${id}`,
        title: name,
        control: {
          kind: 'pick',
          chosen: id === tv.libraryStyle,
          note: id === defaults.libraryStyle ? 'default' : undefined,
          select: () =>
            saveTv({ tvLibraryStyle: id as 'portrait' | 'landscape' }),
        },
      })),
    },
    {
      id: 'controllers',
      label: 'Controllers',
      icon: '◎',
      summary: pad ? (padName(pad) ?? 'Controller') : 'No controller',
      extra: <PadTest model={glyphs.model} />,
      rows: [
        {
          id: 'hints',
          title: 'Button hints',
          description: 'Automatic follows the pad you used last.',
          control: {
            kind: 'choice',
            values: HINTS,
            value: ui.preferences.hintStyle,
            set: (id) => ui.update({ hintStyle: id as HintStyle }),
          },
        },
        {
          id: 'open-on-connect',
          title: 'Open Shadow Mode when a controller connects',
          description: 'Only on the desktop, when nothing else is going on.',
          control: {
            kind: 'switch',
            on: settings.openOnConnect,
            set: (on) => saveCouch({ openOnConnect: on }),
          },
        },
        {
          id: 'vibration',
          title: 'Vibration',
          description: 'A short buzz when something needs you.',
          control: {
            kind: 'switch',
            on: settings.rumble,
            set: (on) => saveCouch({ rumble: on }),
          },
        },
        {
          id: 'deadzone',
          title: 'Stick dead zone',
          description: 'Raise it if focus drifts on its own.',
          control: {
            kind: 'choice',
            values: percent(15, 75, 5),
            value: String(Math.round(settings.deadzone * 100)),
            set: (value) => saveCouch({ deadzone: Number(value) / 100 }),
            wrap: false,
          },
        },
        {
          id: 'hold',
          title: (
            <>
              Hold <ActionKey action="menu" /> for the power menu
            </>
          ),
          description: 'One second, anywhere in Shadow Mode.',
          control: {
            kind: 'switch',
            on: ui.preferences.holdPowerMenu,
            set: (on) => ui.update({ holdPowerMenu: on }),
          },
        },
        {
          id: 'unmapped',
          title: 'Controllers Windows does not map',
          description: 'Use them with the button bindings below.',
          control: {
            kind: 'switch',
            on: settings.allowUnmapped,
            set: (on) => saveCouch({ allowUnmapped: on }),
          },
        },
        ...buttonActions.map((action, i) => ({
          id: `bind-${action}`,
          title: `Button for ${action}`,
          description: (
            <>
              <ActionKey action="confirm" /> picks the next free button.
            </>
          ),
          control: {
            kind: 'action' as const,
            value: buttonHint(pad, bindings[i]!),
            run: () => rebind(i),
          },
        })),
        {
          id: 'reset',
          title: 'Reset controller settings',
          description:
            'Bindings, dead zone and unmapped controllers go back to the defaults.',
          control: {
            kind: 'action',
            run: () =>
              saveCouch({
                ...defaultCouchSettings,
                startupFullscreen: settings.startupFullscreen,
                tvLayout: settings.tvLayout,
                tvLibraryStyle: settings.tvLibraryStyle,
                rumble: settings.rumble,
                openOnConnect: settings.openOnConnect,
                backgroundTrailers: settings.backgroundTrailers,
              }),
          },
        },
      ],
    },
    {
      id: 'sound',
      label: 'Sound',
      icon: '♪',
      summary: !soundEnabled
        ? 'Off'
        : label(
            [
              ['tv', 'Shadow Mode only'],
              ['everywhere', 'Everywhere'],
            ],
            soundWhere,
          ),
      rows: [
        {
          id: 'sound-on',
          title: 'Interface sounds',
          description: 'SHADOW HUB’s own short sounds. Never over a game.',
          control: {
            kind: 'switch',
            on: soundEnabled,
            set: (on) => ui.update({ soundEnabled: on }),
          },
        },
        {
          id: 'volume',
          title: 'Volume',
          control: {
            kind: 'choice',
            values: percent(0, 100, 10),
            value: String(Math.round(soundVolume / 10) * 10),
            set: (value) => ui.update({ soundVolume: Number(value) }),
            wrap: false,
          },
        },
        {
          id: 'where',
          title: 'Where sounds play',
          control: {
            kind: 'choice',
            values: [
              ['tv', 'Shadow Mode only'],
              ['everywhere', 'Everywhere'],
            ],
            value: soundWhere,
            set: (id) => ui.update({ soundWhere: id as SoundWhere }),
          },
        },
        {
          id: 'sound-sample',
          title: 'Play a sample',
          description: 'Shadow Mode’s own sound.',
          control: {
            kind: 'action',
            value: 'Play',
            run: () => playSound('shadowEnter', { sample: true }),
          },
        },
        {
          id: 'game-muted',
          title: 'While a game runs',
          control: { kind: 'info', value: 'Always muted' },
        },
      ],
    },
    {
      id: 'games',
      label: 'Games & launching',
      icon: '▶',
      summary:
        launchWindowTv === 'minimize'
          ? 'Minimize when a game starts'
          : 'Stay open when a game starts',
      rows: gamesRows,
    },
    {
      id: 'system',
      label: 'System',
      icon: '⚙',
      summary: `Version ${about.data?.version ?? '…'}`,
      rows: systemRows,
    },
  ]
}

/** The pad's buttons, lit while held (T2 / T4). */
function PadTest({ model }: { model: ReturnType<typeof hintGlyphs>['model'] }) {
  const { pads, active, available } = useController()
  const pad = pads.find((candidate) => candidate.index === active)
  const pressed = usePressed(pad ? pad.index : null)
  if (!pad)
    return (
      <p className="tv-set__pad-note">
        {available
          ? 'No controller in use. Press any button on one to test it here.'
          : 'Controllers cannot be read here. The keyboard always works.'}
      </p>
    )
  const groups: [string, [PadButton, number][]][] = [
    [
      'Face buttons',
      [
        ['south', 0],
        ['east', 1],
        ['west', 2],
        ['north', 3],
      ],
    ],
    [
      'Shoulders',
      [
        ['leftBumper', 4],
        ['rightBumper', 5],
        ['leftTrigger', 6],
        ['rightTrigger', 7],
      ],
    ],
    [
      'Menu buttons',
      [
        ['view', 8],
        ['menu', 9],
      ],
    ],
  ]
  return (
    <div className="tv-set__pad">
      <div className="tv-set__pad-name">
        {padName(pad) ?? 'Controller'} · connected
      </div>
      <div className="tv-set__pad-note">
        Press buttons to test them: pressed buttons light up.
      </div>
      <div className="tv-set__pad-groups">
        {groups.map(([name, buttons]) => (
          <div key={name} className="tv-set__pad-group">
            <div className="tv-set__pad-keys">
              {buttons.map(([button, index]) => (
                <span
                  key={button}
                  className={cn(
                    'tv-set__pad-key',
                    pressed.includes(index) && 'tv-set__pad-key--lit',
                  )}
                >
                  <PadKey model={model} button={button} />
                  {pressed.includes(index) ? (
                    <span className="sr-only"> pressed</span>
                  ) : null}
                </span>
              ))}
            </div>
            <span>{name}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function RowControl({ control }: { control: Control }) {
  if (control.kind === 'choice') {
    const text =
      control.values.find(([id]) => id === control.value)?.[1] ?? control.value
    return (
      <span className="tv-set__val">
        <span className="tv-set__ar" aria-hidden="true">
          ‹
        </span>
        {text}
        <span className="tv-set__ar" aria-hidden="true">
          ›
        </span>
      </span>
    )
  }
  if (control.kind === 'switch')
    return (
      <span className="tv-set__val">
        <span className="tv-set__word">{control.on ? 'On' : 'Off'}</span>
        <span
          className={cn('tv-set__sw', control.on && 'tv-set__sw--on')}
          aria-hidden="true"
        />
      </span>
    )
  if (control.kind === 'pick')
    return (
      <span className="tv-set__val">
        {control.note ? (
          <span className="tv-set__note">{control.note}</span>
        ) : null}
        {control.chosen ? <span className="tv-set__chosen">In use</span> : null}
      </span>
    )
  if (control.kind === 'action')
    return control.value ? (
      <span className="tv-set__val">{control.value}</span>
    ) : (
      <span className="tv-set__ar" aria-hidden="true">
        ›
      </span>
    )
  return <span className="tv-set__val tv-set__val--info">{control.value}</span>
}

function Row({ row, variant }: { row: TvRow; variant: 'list' | 'pill' }) {
  const descId = useId()
  const { control } = row
  const className = variant === 'list' ? 'tv-set__row' : 'tv-set__opt'
  const text = (
    <span className="tv-set__text">
      <span className="tv-set__t">{row.title}</span>
      {row.description ? (
        <span className="tv-set__d" id={descId}>
          {row.description}
        </span>
      ) : null}
    </span>
  )
  if (control.kind === 'info')
    return (
      <div className={cn(className, `${className}--info`)}>
        {text}
        <RowControl control={control} />
      </div>
    )
  const press = () => {
    if (control.kind === 'choice') step(control, 1)
    else if (control.kind === 'switch') control.set(!control.on)
    else if (control.kind === 'pick') control.select()
    else control.run()
  }
  return (
    <button
      type="button"
      className={className}
      data-tv-setting={row.id}
      role={
        control.kind === 'switch'
          ? 'switch'
          : control.kind === 'pick'
            ? 'radio'
            : undefined
      }
      aria-checked={
        control.kind === 'switch'
          ? control.on
          : control.kind === 'pick'
            ? control.chosen
            : undefined
      }
      aria-describedby={row.description ? descId : undefined}
      onClick={press}
    >
      {text}
      <RowControl control={control} />
    </button>
  )
}

const LAUNCH_STYLES: readonly (readonly [LaunchStyle, string])[] = [
  ['hexfold', 'Hex Fold → Star Bloom'],
  ['warp', 'Star Warp'],
  ['off', 'Off'],
]
const LAUNCH_NAMES: Record<LaunchStyle, string> = {
  hexfold: 'Hex Fold → Star Bloom',
  warp: 'Star Warp',
  off: 'Off',
}

/** The page's own name in this theme: Aurora has Games & launching and System as one page. */
function pageIn(page: string, aurora: boolean) {
  if (aurora)
    return page === 'games' || page === 'system' ? 'games-system' : page
  return page === 'games-system' ? 'games' : page
}

/** What scrolls when a page is longer than the screen: Aurora's whole page, the other themes' right side. */
function scrollerOf(screen: HTMLElement | null) {
  return screen?.classList.contains('tv-set--aurora')
    ? screen
    : (screen?.querySelector<HTMLElement>('.tv-set__panel') ?? null)
}

const SELECT_HINTS: TvHint[] = [
  { action: 'confirm', label: 'Select' },
  { action: 'favorite', label: 'Preview' },
  {
    action: 'previous',
    label: 'Change value',
    buttons: ['leftBumper', 'rightBumper'],
  },
  { action: 'back', label: 'Back' },
]

/**
 * TV settings (Batch E-TV): Obsidian (and custom themes) list categories on the left and rows on
 * the right (T1/T2); Aurora shows the categories as cards and a category as centred options
 * (T3/T4, D44). ‹ › values change with the D-pad left and right or L1/R1; A selects; B goes back.
 */
export function TvSettings() {
  const { appearance } = useAppearance()
  const chosenTv = useTvSettings()
  const launchChosen = useLaunchPrefs().data?.style ?? 'hexfold'
  // D103: the preview shows what the row with focus would choose, before it is chosen; Y opens it full screen.
  const [peek, setPeek] = useState<string | null>(null)
  const [fullPreview, setFullPreview] = useState(false)
  // Inside a page (on one of its rows), or on the settings home: Aurora's cards, the other themes' list of pages.
  // The same in every theme, so changing the theme from a row stays on that row's page.
  const [inside, setInside] = useState(false)
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null
      const row =
        target
          ?.closest?.('[data-tv-setting]')
          ?.getAttribute('data-tv-setting') ?? null
      setPeek(row)
      if (row) setInside(true)
      else if (target?.closest?.('[data-tv-category]')) setInside(false)
    }
    document.addEventListener('focusin', onFocus)
    return () => document.removeEventListener('focusin', onFocus)
  }, [])
  const previewed = previewedFor(peek, {
    layout: chosenTv.layout,
    landscape: chosenTv.landscapeFocus,
    theme: appearance.resolvedThemeId,
    topBar: chosenTv.topBar,
  })
  const aurora = appearance.resolvedThemeId === 'aurora'
  const [error, setError] = useState<string | null>(null)
  const screen = useRef<HTMLElement>(null)
  // Aurora draws a page's rows in a column of their own, so between it and another theme they are new elements:
  // the row that had focus takes it again, before anything is painted, and each way of drawing scrolls to where
  // it was last.
  const scrolls = useRef(new Map<boolean, number>())
  const keepScroll = () => {
    const page = scrollerOf(screen.current)
    // Which one is on the page now, also when presses come faster than the answers.
    if (page) scrolls.current.set(page === screen.current, page.scrollTop)
  }
  const all = useCategories(setError, keepScroll)
  // W-T2 (as drawn): Aurora merges Games & launching and System into one card, with ⚙ (W-T1).
  const categories: TvCategory[] = aurora
    ? [
        ...all.filter((c) => c.id !== 'games' && c.id !== 'system'),
        {
          id: 'games-system',
          label: 'Games & system',
          icon: '⚙',
          summary: all.find((c) => c.id === 'games')!.summary,
          rows: [
            ...all.find((c) => c.id === 'games')!.rows,
            ...all.find((c) => c.id === 'system')!.rows,
          ],
        },
      ]
    : all
  const [chosen, setCurrent] = useState(categories[0]!.id)
  const current = pageIn(chosen, aurora)
  const latest = useRef(categories)
  useEffect(() => {
    latest.current = categories
  })
  const drawnFor = useRef(aurora)
  const focusedRow = useRef(peek)
  useLayoutEffect(() => {
    focusedRow.current = peek
  }, [peek])
  useLayoutEffect(() => {
    if (drawnFor.current === aurora) return
    drawnFor.current = aurora
    const page = scrollerOf(screen.current)
    if (page) page.scrollTop = scrolls.current.get(aurora) ?? 0
    const row = focusedRow.current
      ? screen.current?.querySelector<HTMLElement>(
          `[data-tv-setting="${CSS.escape(focusedRow.current)}"]`,
        )
      : null
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [aurora])
  // D66 (32): the page slides in from the direction of the category picked.
  const panel = useRef<HTMLDivElement>(null)
  const shownCategory = useRef(current)
  useLayoutEffect(() => {
    const before = shownCategory.current
    shownCategory.current = current
    if (before === current || !panel.current) return
    const order = (id: string) =>
      latest.current.findIndex((category) => category.id === id)
    slideSettingsPage(panel.current, order(current) > order(before) ? 1 : -1)
  }, [current])
  // Where focus goes once the next screen is on the page (a selector), set by A and B.
  const pendingFocus = useRef<string | null>(null)
  useEffect(() => {
    if (!pendingFocus.current) return
    screen.current?.querySelector<HTMLElement>(pendingFocus.current)?.focus()
    pendingFocus.current = null
  })

  // ‹ › on the focused row: the D-pad left/right and L1/R1 change its value.
  useEffect(() => {
    const focused = () => {
      const id = (document.activeElement as HTMLElement | null)?.dataset
        .tvSetting
      if (!id) return null
      for (const category of latest.current)
        for (const row of category.rows) if (row.id === id) return row
      return null
    }
    const change = (event: Event, by: 1 | -1) => {
      const row = focused()
      if (!row) return
      const { control } = row
      if (control.kind === 'choice') step(control, by)
      else if (control.kind === 'switch') control.set(by === 1)
      else return
      event.preventDefault()
    }
    const onDirection = (event: Event) => {
      const direction = (event as CustomEvent<string>).detail
      if (direction === 'left' || direction === 'right')
        change(event, direction === 'right' ? 1 : -1)
    }
    const onTab = (event: Event) =>
      change(event, (event as CustomEvent<1 | -1>).detail)
    const onBack = (event: Event) => {
      // From a row back to the settings home, on the page it belongs to. From there, Back leaves the settings.
      if (!inside) return
      event.preventDefault()
      const page = `[data-tv-category="${current}"]`
      const listed = screen.current?.querySelector<HTMLElement>(page)
      if (listed) listed.focus()
      else pendingFocus.current = page
      setInside(false)
    }
    window.addEventListener('tv-direction', onDirection)
    window.addEventListener('tv-tab', onTab)
    window.addEventListener('tv-back', onBack)
    return () => {
      window.removeEventListener('tv-direction', onDirection)
      window.removeEventListener('tv-tab', onTab)
      window.removeEventListener('tv-back', onBack)
    }
  }, [current, inside])

  const launchPeek = /^launch-(hexfold|warp|off)$/.exec(peek ?? '')?.[1] as
    LaunchStyle | undefined
  const launchShown: LaunchStyle | null =
    current === 'launch' ? (launchPeek ?? launchChosen) : null
  useEffect(() => {
    const onAction = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== 'favorite') return
      if (!PREVIEW_CATEGORIES.has(current)) return
      event.preventDefault()
      setFullPreview(true)
    }
    window.addEventListener('tv-action', onAction)
    return () => window.removeEventListener('tv-action', onAction)
  }, [current])

  const focusFirstRow = () => {
    // Rows already on the page (Obsidian) get focus now; Aurora's appear after the next commit.
    const row = screen.current?.querySelector<HTMLElement>('[data-tv-setting]')
    if (row) row.focus()
    else pendingFocus.current = '[data-tv-setting]'
  }
  const problem = error ? (
    <p className="tv-set__error" role="alert">
      {error}
    </p>
  ) : null

  if (aurora && !inside)
    return (
      <section
        ref={screen}
        className="tv-screen tv-set tv-set--aurora"
        aria-label="Shadow Mode settings"
      >
        <h1 className="tv-set__heading">Shadow Mode settings</h1>
        <p className="tv-set__lead">Choose a card to change it.</p>
        <div className="tv-set__cards">
          {categories.map((category, index) => (
            <button
              key={category.id}
              type="button"
              className="tv-set__card"
              data-tv-category={category.id}
              data-focus-default={index === 0 ? true : undefined}
              onClick={() => {
                setCurrent(category.id)
                setInside(true)
                focusFirstRow()
              }}
            >
              <span className="tv-set__icon" aria-hidden="true">
                {category.icon}
              </span>
              <span className="tv-set__card-t">{category.label}</span>
              <span className="tv-set__card-d">{category.summary}</span>
            </button>
          ))}
        </div>
        {problem}
        <TvHints
          hints={[
            { action: 'confirm', label: 'Open' },
            { action: 'back', label: 'Back' },
          ]}
        />
      </section>
    )

  if (aurora) {
    const category = categories.find((c) => c.id === current)!
    return (
      <section
        ref={screen}
        className="tv-screen tv-set tv-set--aurora"
        aria-label={category.label}
      >
        <h1 className="tv-set__heading">{category.label}</h1>
        {category.extra}
        {PREVIEW_CATEGORIES.has(category.id) ? (
          <PreviewCard previewed={previewed} launch={launchShown} />
        ) : null}
        <div className="tv-set__opts" data-nav="vertical">
          {category.rows.map((row) => (
            <Row key={row.id} row={row} variant="pill" />
          ))}
        </div>
        {problem}
        {fullPreview ? (
          <FullPreview
            previewed={previewed}
            launch={launchShown}
            onClose={() => setFullPreview(false)}
          />
        ) : null}
        {fullPreview ? (
          <FullPreview
            previewed={previewed}
            launch={launchShown}
            onClose={() => setFullPreview(false)}
          />
        ) : null}
        <TvHints hints={SELECT_HINTS} />
      </section>
    )
  }

  const category = categories.find((c) => c.id === current) ?? categories[0]!
  return (
    <section
      ref={screen}
      className="tv-screen tv-set"
      aria-label="Shadow Mode settings"
    >
      <nav
        className="tv-set__cats"
        data-nav="vertical"
        aria-label="Shadow Mode settings categories"
      >
        <div className="tv-set__label">SHADOW MODE SETTINGS</div>
        {categories.map((item, index) => (
          <button
            key={item.id}
            type="button"
            className={cn(
              'tv-set__cat',
              item.id === category.id && 'tv-set__cat--on',
            )}
            aria-current={item.id === category.id ? 'true' : undefined}
            data-tv-category={item.id}
            data-focus-default={index === 0 ? true : undefined}
            onFocus={() => setCurrent(item.id)}
            onClick={() => {
              setCurrent(item.id)
              focusFirstRow()
            }}
          >
            {item.label}
            <span aria-hidden="true">›</span>
          </button>
        ))}
      </nav>
      <div className="tv-set__divider" aria-hidden="true" />
      <div className="tv-set__panel" ref={panel}>
        <h1 className="tv-set__title">{category.label}</h1>
        {category.extra}
        {PREVIEW_CATEGORIES.has(category.id) ? (
          <PreviewCard previewed={previewed} launch={launchShown} />
        ) : null}
        <div className="tv-set__group" data-nav="vertical">
          {category.rows.map((row) => (
            <Row key={row.id} row={row} variant="list" />
          ))}
        </div>
        {problem}
      </div>
      {fullPreview ? (
        <FullPreview
          previewed={previewed}
          launch={launchShown}
          onClose={() => setFullPreview(false)}
        />
      ) : null}
      <TvHints hints={SELECT_HINTS} />
    </section>
  )
}
