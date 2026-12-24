import { createMemoryHistory } from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { emitAction } from '@/features/controller/input'
import { tvFocus } from '@/features/tv/tv-focus'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { couchIpc, defaultCouchSettings } from '@/lib/couch-ipc'
import { libraryIpc, playIpc } from '@/lib/ipc'
import {
  saveIpc,
  type SaveJob,
  type SaveProfileView,
  type SaveView,
} from '@/lib/save-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

/** A made-up game's save folder with this many copies. */
function folder(
  gameId: string,
  copies: number,
  over: { id?: string; active?: boolean; state?: string } = {},
): SaveProfileView {
  const id = over.id ?? `p-${gameId}`
  return {
    profile: {
      id,
      gameId,
      gameSourceId: null,
      name: 'Saves',
      active: over.active ?? true,
      autoBackup: true,
      createdAt: 1,
    },
    roots: [],
    history: Array.from({ length: copies }, (_, i) => ({
      id: `${id}-${i}`,
      profileId: id,
      createdAt: Date.now() - (i + 1) * 3_600_000,
      reason: 'post_session',
      parentId: null,
      totalBytes: 2048,
      changedFiles: 1,
      pinned: false,
      state: over.state ?? 'available',
      contentHash: `${id}-${i}`,
    })),
    bytes: copies * 2048,
  }
}
const job = (profileId: string, state: string): SaveJob => ({
  id: 'job-1',
  profileId,
  snapshotId: 's',
  safetyId: 's',
  createdAt: 1,
  state,
  errorCode: null,
})

interface Case {
  profiles: SaveProfileView[]
  jobs?: SaveJob[]
  /** Games whose folder can't be found. */
  missing?: string[]
  /** Folders whose last backup was over the size limit. */
  skipped?: string[]
  /** A folder with a Cloud conflict. */
  conflict?: string
}

function configure(data: Case) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(couchIpc, 'state').mockResolvedValue({
    preferences: defaultCouchSettings,
    fullscreen: false,
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'page').mockResolvedValue({
    revision: 1,
    total: 0,
    items: [],
  })
  vi.spyOn(cloudIpc, 'view').mockResolvedValue({
    account: null,
    bindings: data.conflict
      ? [{ profileId: data.conflict, state: 'conflict' }]
      : [],
    busy: false,
    productionReady: false,
    localHeads: {},
  } as never)
  vi.spyOn(saveIpc, 'missingFolders').mockResolvedValue(
    (data.missing ?? []).map((gameId) => ({
      rootId: `r-${gameId}`,
      gameId,
      active: true,
    })),
  )
  const view: SaveView = {
    profiles: data.profiles,
    jobs: data.jobs ?? [],
    settings: {
      autoBackup: true,
      keepLatest: 10,
      dailyDays: 30,
      capBytes: null,
    },
    totalBytes: 0,
    busy: false,
    gameTitles: { a: 'Ashen Gate', b: 'Iron Orchard' },
    sizeSkips: (data.skipped ?? []).map((profileId) => ({
      profileId,
      sizeBytes: 9,
      limitBytes: 1,
      skippedAt: 1,
    })),
  }
  return vi.spyOn(saveIpc, 'view').mockResolvedValue(view)
}
const open = (path: string) =>
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)
const badge = () => document.querySelector('.tv-badge')

afterEach(() => vi.restoreAllMocks())

const cases: [string, Case, string, string][] = [
  ['no game has a save folder', { profiles: [] }, 'No save backups yet', 'off'],
  [
    'folders are set but nothing is copied yet',
    { profiles: [folder('a', 0), folder('b', 0)] },
    'No save backups yet',
    'off',
  ],
  [
    'the only copies were removed',
    { profiles: [folder('a', 2, { state: 'pruned' })] },
    'No save backups yet',
    'off',
  ],
  [
    'every game is backed up',
    { profiles: [folder('a', 2), folder('b', 1)] },
    'Saves safe',
    'saves',
  ],
  [
    'only some games are backed up',
    { profiles: [folder('a', 2), folder('b', 0)] },
    '1 game not backed up yet',
    'off',
  ],
  [
    'a new folder has no copy, only the old one has',
    {
      profiles: [
        folder('a', 0),
        folder('a', 2, { id: 'old', active: false }),
        folder('b', 1),
      ],
    },
    '1 game not backed up yet',
    'off',
  ],
  [
    'a folder is missing, though it has copies',
    { profiles: [folder('a', 2), folder('b', 1)], missing: ['a'] },
    'Save folder missing',
    'problem',
  ],
  [
    'two folders are missing',
    { profiles: [folder('a', 2), folder('b', 0)], missing: ['a', 'b'] },
    'Save folders missing',
    'problem',
  ],
  [
    'Cloud has a different save',
    { profiles: [folder('a', 2)], conflict: 'p-a' },
    'Save conflict',
    'problem',
  ],
  [
    'a restore stopped halfway',
    { profiles: [folder('a', 2)], jobs: [job('p-a', 'needs_recovery')] },
    'Restore not finished',
    'problem',
  ],
  [
    'the last backup was over the size limit',
    { profiles: [folder('a', 2), folder('b', 1)], skipped: ['p-a'] },
    'Save backup skipped',
    'problem',
  ],
  [
    'the person switched every backup off',
    { profiles: [folder('a', 2, { active: false })] },
    'Save backups are off',
    'off',
  ],
  [
    'a finished restore, and a switched-off game beside a safe one, are no problem',
    {
      profiles: [folder('a', 2), folder('b', 1, { active: false })],
      jobs: [job('p-a', 'completed')],
    },
    'Saves safe',
    'saves',
  ],
]

describe('the saves badge in Shadow Mode', () => {
  it.each(cases)('%s', async (_, data, text, tone) => {
    configure(data)
    open('/tv')
    await waitFor(() => expect(badge()).toHaveTextContent(text))
    expect(badge()!.textContent).toBe(text)
    expect(badge()).toHaveClass(`tv-badge--${tone}`)
  })

  it.each(['/tv/library', '/tv/collections', '/tv/saves', '/tv/settings'])(
    'says the same on %s',
    async (path) => {
      configure({ profiles: [] })
      open(path)
      await waitFor(() =>
        expect(badge()).toHaveTextContent('No save backups yet'),
      )
      expect(screen.queryByText('Saves safe')).toBeNull()
    },
  )

  it('claims nothing before the answer is there, and says so when it can’t be read', async () => {
    let refuse: (error: string) => void = () => {}
    configure({ profiles: [] }).mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject
      }),
    )
    open('/tv')
    await screen.findByRole('navigation', { name: 'Shadow Mode' })
    expect(badge()).toBeNull()
    act(() => refuse('save_storage'))
    await waitFor(() =>
      expect(badge()).toHaveTextContent('Save backups can’t be read'),
    )
  })

  it('says the same in the quick menu', async () => {
    configure({ profiles: [] })
    open('/tv/settings')
    await screen.findByRole('navigation', { name: 'Shadow Mode' })
    tvFocus.set(null)
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    expect(await within(menu).findByText('No save backups yet')).toBeVisible()
    expect(within(menu).queryByText('Saves safe')).toBeNull()
  })
})

describe('"Saves protected" in the sidebar', () => {
  const meter = () => screen.findByRole('meter', { name: 'Saves protected' })

  it('is not there when no game is backed up from a folder', async () => {
    configure({ profiles: [folder('b', 1, { active: false })] })
    open('/library')
    await screen.findByRole('navigation', { name: 'Library' })
    await waitFor(() => expect(saveIpc.view).toHaveBeenCalled())
    expect(screen.queryByText('Saves protected')).toBeNull()
  })

  it('counts only the games that really are', async () => {
    configure({
      profiles: [
        folder('a', 2),
        folder('b', 2),
        folder('c', 0),
        folder('d', 1),
        folder('e', 1),
      ],
      missing: ['b'],
      skipped: ['p-d'],
      jobs: [job('p-e', 'applying')],
    })
    open('/library')
    const bar = await meter()
    await waitFor(() => expect(bar).toHaveAttribute('aria-valuenow', '1'))
    expect(bar).toHaveAttribute('aria-valuemax', '5')
    expect(bar.parentElement).toHaveTextContent('1 of 5')
    expect(bar.parentElement).toHaveTextContent(
      '1 save folder missing · 1 restore not finished · 1 over the size limit · 1 game is not backed up yet',
    )
  })
})

it('Settings › Saves & backups counts the same games as protected', async () => {
  configure({
    profiles: [
      folder('a', 2),
      folder('b', 2),
      folder('c', 1, { active: false }),
      folder('d', 1),
    ],
    missing: ['b'],
    skipped: ['p-d'],
  })
  open('/settings?page=saves')
  const summary = await screen.findByRole('group', { name: 'Summary' })
  await waitFor(() =>
    expect(summary).toHaveTextContent(
      'PROTECTED1 game1 save folder missing · 1 over the size limit · 1 switched off',
    ),
  )
})
