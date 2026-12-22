import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { glidePill, rectOfElement } from '@/features/motion/pack-1'
import { slideSettingsPage } from '@/features/motion/pack-3'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Icon, type IconName } from '@/components/icons'
import { BetaPlans, CloudAfterBeta } from '@/features/cloud/cloud-after-beta'
import { CloudBilling } from '@/features/cloud/cloud-billing'
import { AccountPage, CloudSettings } from '@/features/cloud/cloud-settings'
import { LocalAchievements } from '@/features/library/local-achievements'
import { ProfilePage } from '@/features/profile/profile-page'
import { SaveGuardDiscord } from '@/features/preview/preview-pages'
import { DiskSpace } from '@/features/stats/disk-space'
import { RestoreWholePc } from '@/features/saves/restore-whole-pc'
import { AppearancePage } from './appearance-page'
import { ControllersPage } from './controllers-page'
import { EmulationSettings } from './emulation-settings'
import { GamesPage } from './games-page'
import { LibrarySourcesPage } from './library-sources-page'
import { ExtensionSettings } from './extension-settings'
import { MetadataSettings } from './metadata-settings'
import { ConnectedAccounts } from './connected-accounts'
import { SaveHistoryPage, SaveRulesPage, SavesPage } from './saves-pages'
import { AchievementFilesPage } from './achievement-files-page'
import { useDeveloperOptions } from './ui-preferences'
import { PrivacyPage, SoundPage } from './sound-privacy-pages'
import { AboutPage, SystemPage } from './system-pages'
import './settings.css'

export type SettingsPageId =
  | 'appearance'
  | 'profile'
  | 'library'
  | 'games'
  | 'controllers'
  | 'sound'
  | 'saves'
  | 'disk'
  | 'saveguard'
  | 'restore-pc'
  | 'cloud'
  | 'connected'
  | 'plans'
  | 'account'
  | 'privacy'
  | 'metadata'
  | 'emulators'
  | 'extensions'
  | 'achievements'
  | 'save-rules'
  | 'system'
  | 'about'
  | 'achievement-files'

interface SettingsPageEntry {
  id: SettingsPageId
  icon: IconName
  label: string
  group: 'GENERAL' | 'YOUR DATA' | 'ADVANCED' | 'ABOUT'
  lead: string
  /** Row titles and other words the search finds this page by. */
  keywords: string[]
  render: () => ReactNode
  /** A page reached from another one, not listed: the list marks its parent. */
  parent?: SettingsPageId
  /** Not finished: the list and the title carry a small PREVIEW chip beside the name. */
  preview?: boolean
  /** Listed (under ADVANCED) only while Developer options is on (Settings › System). */
  developer?: boolean
}

/**
 * Batch E's settings list. "Your data" uses Batch F's items (W-E2); Saves, Cloud, plans and
 * account keep their current panels until their redesign (5.8). ADVANCED holds the settings the
 * board does not place, unchanged in behaviour (W-E1).
 */
const SETTINGS_PAGES: SettingsPageEntry[] = [
  {
    id: 'appearance',
    icon: 'palette',
    label: 'Appearance',
    group: 'GENERAL',
    lead: 'Themes change colours on the desktop and the whole style in Shadow Mode.',
    keywords: [
      'theme',
      'obsidian',
      'aurora',
      'tv',
      'home layout',
      'library style',
      'open details first',
      'reduce motion',
      'performance mode',
      'custom theme',
    ],
    render: () => <AppearancePage />,
  },
  {
    id: 'profile',
    icon: 'user',
    label: 'Profile',
    group: 'GENERAL',
    lead: 'Your name, picture, banner and the games you want to show. It stays on this PC.',
    keywords: [
      'profile',
      'name',
      'avatar',
      'picture',
      'banner',
      'showcase',
      'pinned games',
    ],
    render: () => <ProfilePage />,
  },
  {
    id: 'library',
    icon: 'folder',
    label: 'Library & sources',
    group: 'GENERAL',
    lead: 'Where SHADOW HUB finds your games. It only reads what the stores already know; nothing is installed or uploaded.',
    keywords: [
      'stores',
      'steam',
      'epic',
      'gog',
      'ea',
      'ubisoft',
      'rescan',
      'scan',
      'game folders',
      'web api key',
      'uninstalled',
    ],
    render: () => <LibrarySourcesPage />,
  },
  {
    id: 'games',
    icon: 'play',
    label: 'Games & launching',
    group: 'GENERAL',
    lead: 'What happens around a game. SHADOW HUB goes quiet while you play.',
    keywords: [
      'window',
      'minimize',
      'stay open',
      'start with windows',
      'f11',
      'close button',
      'notification area',
      'quit',
    ],
    render: () => <GamesPage />,
  },
  {
    id: 'controllers',
    icon: 'pad',
    label: 'Controllers',
    group: 'GENERAL',
    lead: 'SHADOW HUB works with Xbox, PlayStation and most other controllers, and always with a keyboard.',
    keywords: [
      'controller',
      'gamepad',
      'xbox',
      'playstation',
      'dualsense',
      'button hints',
      'vibration',
      'rumble',
      'dead zone',
      'power menu',
    ],
    render: () => <ControllersPage />,
  },
  {
    id: 'sound',
    icon: 'speaker',
    label: 'Sound',
    group: 'GENERAL',
    lead: 'Short interface sounds. Every sound has something you can see, so nothing depends on hearing it.',
    keywords: ['sound', 'volume', 'audio', 'sample'],
    render: () => <SoundPage />,
  },
  {
    id: 'saves',
    icon: 'shield',
    label: 'Saves & backups',
    group: 'YOUR DATA',
    lead: 'Copied after every session. Backups on this PC are free, forever.',
    keywords: [
      'saves',
      'backup',
      'restore',
      'save location',
      'restore this pc',
    ],
    render: () => <SavesPage />,
  },
  {
    id: 'disk',
    icon: 'drive',
    label: 'Disk space',
    group: 'YOUR DATA',
    lead: 'What your installed games take, drive by drive, and SHADOW HUB’s own files.',
    keywords: ['disk', 'space', 'storage', 'drive', 'size', 'uninstall'],
    render: () => <DiskSpace />,
  },
  {
    id: 'saveguard',
    icon: 'restore',
    label: 'Save Guard & Discord',
    group: 'YOUR DATA',
    lead: 'A safety copy at every Play, and your Discord status.',
    keywords: ['save guard', 'discord', 'status', 'safety copy'],
    render: () => <SaveGuardDiscord />,
  },
  {
    id: 'restore-pc',
    icon: 'restore',
    label: 'Restore this PC',
    group: 'YOUR DATA',
    parent: 'saves',
    lead: 'Put every game’s saves back at once, for example after reinstalling Windows.',
    keywords: ['restore this pc', 'reinstall', 'whole pc', 'date'],
    render: () => <RestoreWholePc />,
  },
  {
    id: 'cloud',
    icon: 'cloud',
    label: 'Cloud & devices',
    group: 'YOUR DATA',
    lead: 'Your saves and library on every PC you sign in to, encrypted before they leave this one.',
    keywords: [
      'cloud',
      'sync',
      'devices',
      'recovery key',
      'encryption',
      'what syncs',
      'cloud saves',
    ],
    render: () =>
      __BETA__ ? (
        <CloudAfterBeta what="Cloud will keep your saves and settings on every PC you play on, encrypted before they leave this one." />
      ) : (
        <CloudSettings />
      ),
  },
  {
    id: 'connected',
    icon: 'link',
    label: 'Connected accounts',
    group: 'YOUR DATA',
    lead: 'Store accounts SHADOW HUB can read your games and achievements from.',
    keywords: [
      'connected accounts',
      'steam',
      'web api key',
      'epic',
      'xbox',
      'gog',
      'retroachievements',
    ],
    render: () => <ConnectedAccounts />,
  },
  {
    id: 'plans',
    icon: 'card',
    label: 'Plans & billing',
    group: 'YOUR DATA',
    lead: 'Local features are free forever. Cloud is optional.',
    keywords: [
      'plans',
      'billing',
      'cloud plus',
      'subscription',
      'invoice',
      'paddle',
    ],
    render: () =>
      __BETA__ ? (
        <>
          <CloudAfterBeta what="Plans and billing open with Cloud. The beta takes no payment." />
          <BetaPlans />
        </>
      ) : (
        <CloudBilling />
      ),
  },
  {
    id: 'account',
    icon: 'lock',
    label: 'Account & security',
    group: 'YOUR DATA',
    lead: 'Your library works without an account.',
    keywords: [
      'account',
      'sign in',
      'sign out',
      'password',
      'two-step',
      'security',
      'delete account',
    ],
    render: () =>
      __BETA__ ? (
        <CloudAfterBeta what="Accounts are for Cloud, so there is nothing to sign in to yet." />
      ) : (
        <AccountPage />
      ),
  },
  {
    id: 'privacy',
    icon: 'eyeoff',
    label: 'Privacy & diagnostics',
    group: 'YOUR DATA',
    lead: 'What SHADOW HUB’s server sees, and the logs that help when something goes wrong.',
    keywords: ['privacy', 'diagnostics', 'logs', 'crash reports', 'export'],
    render: () => <PrivacyPage />,
  },
  {
    id: 'metadata',
    icon: 'image',
    label: 'Metadata & artwork',
    group: 'ADVANCED',
    lead: 'Where SHADOW HUB gets game details and pictures, and how artwork behaves.',
    keywords: [
      'metadata',
      'artwork',
      'igdb',
      'steamgriddb',
      'api key',
      'animated artwork',
      'nsfw',
      'style my library',
    ],
    render: () => <MetadataSettings />,
  },
  {
    id: 'emulators',
    icon: 'chip',
    label: 'Emulators',
    group: 'ADVANCED',
    lead: 'Play games you own through the emulators on this PC.',
    keywords: ['emulator', 'rom', 'retroarch', 'pcsx2', 'dolphin', 'scan'],
    render: () => <EmulationSettings />,
  },
  {
    id: 'achievement-files',
    icon: 'trophy',
    label: 'Local achievement files',
    group: 'ADVANCED',
    lead: 'Achievements unlocked in achievement files on this PC, read without changing them.',
    keywords: [
      'achievements',
      'local achievement files',
      'emulator',
      'unlocks',
      'folders',
      'local',
    ],
    render: () => <AchievementFilesPage />,
  },
  {
    id: 'extensions',
    icon: 'puzzle',
    label: 'Extensions',
    group: 'ADVANCED',
    developer: true,
    lead: 'Programs that read or add to your library through SHADOW HUB’s local API.',
    keywords: ['extensions', 'api', 'grant', 'plugin'],
    render: () => <ExtensionSettings />,
  },
  {
    id: 'achievements',
    icon: 'trophy',
    label: 'Achievement rule packs',
    group: 'ADVANCED',
    developer: true,
    lead: 'Achievements you define for games that have none.',
    keywords: ['achievements', 'rule packs', 'custom'],
    render: () => <LocalAchievements />,
  },
  {
    id: 'save-rules',
    icon: 'shield',
    label: 'Save rules',
    group: 'ADVANCED',
    developer: true,
    lead: 'Save definitions as JSON, approved folders, and the total limit for backups.',
    keywords: ['save rules', 'json', 'approved folders', 'definitions'],
    render: () => <SaveRulesPage />,
  },
  {
    id: 'system',
    icon: 'gear',
    label: 'System',
    group: 'ABOUT',
    lead: 'Version, where your data lives, and backups of your library.',
    keywords: [
      'system',
      'version',
      'data folder',
      'snapshot',
      'export',
      'restore',
      'developer options',
      'portable',
    ],
    render: () => <SystemPage />,
  },
  {
    id: 'about',
    icon: 'info',
    label: 'About SHADOW HUB',
    group: 'ABOUT',
    lead: 'SHADOW HUB, a local game library for Windows.',
    keywords: ['about', 'version', 'licences', 'licenses'],
    render: () => <AboutPage />,
  },
]

const GROUPS = ['GENERAL', 'YOUR DATA', 'ADVANCED', 'ABOUT'] as const

/** The small chip that says a page is not finished. The space before it keeps the name readable aloud. */
function PreviewChip() {
  return (
    <>
      {' '}
      <span className="sh-settings__tag">Preview</span>
    </>
  )
}

function settingsPage(id: string | undefined): SettingsPageEntry {
  return SETTINGS_PAGES.find((page) => page.id === id) ?? SETTINGS_PAGES[0]!
}

/** Settings (Batch E): the settings list on the left, the chosen page on the right. */
export function SettingsPage() {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as {
    page?: string
    game?: string
  }
  const page = settingsPage(search.page)
  const [term, setTerm] = useState('')
  const developer = useDeveloperOptions().on
  const main = useRef<HTMLDivElement>(null)
  // D66 (32): the page slides in from the direction of the item picked (further down the list is up
  // from below) and the highlight glides to the new row.
  const nav = useRef<HTMLElement>(null)
  const shown = useRef<{ id: string; item: HTMLElement | null } | null>(null)
  const topId = page.parent ?? page.id
  useLayoutEffect(() => {
    const item =
      nav.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? null
    const before = shown.current
    if (before && before.id !== topId) {
      const order = (id: string) =>
        SETTINGS_PAGES.findIndex((entry) => entry.id === id)
      const direction = order(topId) > order(before.id) ? 1 : -1
      const inner = main.current?.querySelector<HTMLElement>('.sh-settings__in')
      if (inner) slideSettingsPage(inner, direction)
      if (nav.current && item && before.item?.isConnected)
        void glidePill(
          nav.current,
          rectOfElement(before.item),
          rectOfElement(item),
          item,
        )
    }
    shown.current = { id: topId, item }
  }, [topId])
  const matches = useMemo(() => {
    const words = term.trim().toLowerCase()
    const listed = SETTINGS_PAGES.filter(
      (entry) => developer || !entry.developer,
    )
    if (!words) return listed
    return listed.filter((entry) =>
      [entry.label, ...entry.keywords].some((text) =>
        text.toLowerCase().includes(words),
      ),
    )
  }, [term, developer])
  const open = (id: SettingsPageId) => {
    void navigate({ to: '/settings', search: { page: id } })
    main.current?.scrollTo?.({ top: 0 })
  }
  return (
    <div className="sh-settings">
      <nav className="sh-settings__nav" aria-label="Settings" ref={nav}>
        <button
          type="button"
          className="sh-settings__back"
          onClick={() => void navigate({ to: '/library' })}
        >
          <span aria-hidden="true">←</span> Library
        </button>
        <label className="sh-settings__search">
          <Icon name="search" size={16} />
          <input
            type="search"
            placeholder="Search settings"
            aria-label="Search settings"
            value={term}
            onChange={(event) => setTerm(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && matches[0]) open(matches[0].id)
              if (event.key === 'Escape') setTerm('')
            }}
          />
        </label>
        {matches.length === 0 ? (
          <p className="sh-settings__none" role="status">
            No settings match “{term.trim()}”.
          </p>
        ) : (
          GROUPS.map((group) => {
            const items = matches.filter(
              (entry) => entry.group === group && !entry.parent,
            )
            if (items.length === 0) return null
            return (
              <div key={group} role="group" aria-label={group}>
                <div className="sh-settings__group" aria-hidden="true">
                  {group}
                </div>
                {items.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className="sh-settings__item"
                    aria-current={
                      entry.id === (page.parent ?? page.id) ? 'page' : undefined
                    }
                    // The whole name when the row has to cut it short.
                    title={entry.label}
                    onClick={() => open(entry.id)}
                  >
                    <span className="sh-settings__icon" aria-hidden="true">
                      <Icon name={entry.icon} size={18} />
                    </span>
                    <span className="sh-settings__text">
                      <span className="sh-settings__label">{entry.label}</span>
                      {entry.preview ? <PreviewChip /> : null}
                    </span>
                  </button>
                ))}
              </div>
            )
          })
        )}
      </nav>
      <div className="sh-settings__main" ref={main}>
        <div className="sh-settings__in">
          {page.id === 'saves' && search.game ? (
            <SaveHistoryPage gameId={search.game} />
          ) : (
            <>
              <h1 className="sh-settings__title">
                {page.label}
                {page.preview ? <PreviewChip /> : null}
              </h1>
              <p className="sh-settings__lead">{page.lead}</p>
              <div className="sh-settings__hosted">{page.render()}</div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
