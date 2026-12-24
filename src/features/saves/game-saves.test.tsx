import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppearanceContext } from '@/features/appearance/appearance-context'
import { fallbackAppearance } from '@/lib/appearance-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { saveIpc, type SaveSnapshot, type SaveView } from '@/lib/save-ipc'
import { GameSaves } from './game-saves'

const copy = (id: string, at: number): SaveSnapshot => ({
  id,
  profileId: 'p1',
  createdAt: at,
  reason: 'manual',
  parentId: null,
  totalBytes: 42,
  changedFiles: 1,
  pinned: false,
  state: 'available',
  contentHash: 'hash',
})
const base: SaveView = {
  profiles: [
    {
      profile: {
        id: 'p1',
        gameId: 'g1',
        gameSourceId: null,
        name: 'Saves',
        active: true,
        autoBackup: true,
        createdAt: 1,
      },
      roots: [
        {
          id: 'r1',
          profileId: 'p1',
          path: 'E:\\Made up\\Saves',
          kind: 'directory',
          origin: 'user',
          confidence: 'user',
          filtersJson: '{}',
        },
      ],
      history: [copy('new', 2000), copy('old', 1000)],
      bytes: 84,
    },
  ],
  jobs: [],
  settings: { autoBackup: true, keepLatest: 10, dailyDays: 30, capBytes: null },
  totalBytes: 84,
  busy: false,
  gameTitles: { g1: 'Ashen Gate' },
}
const game = {
  id: 'g1',
  title: 'Ashen Gate',
  sources: [{ gameSourceId: 's1', sourceLabel: 'Game folders' }],
  installations: [],
} as unknown as LibraryItem

afterEach(() => vi.restoreAllMocks())

function show(view: SaveView, missing: string[] = [], theme = 'obsidian') {
  vi.spyOn(saveIpc, 'view').mockResolvedValue(view)
  vi.spyOn(saveIpc, 'missingFolders').mockResolvedValue(
    missing.map((rootId) => ({ rootId, gameId: 'g1', active: true })),
  )
  // Every folder can be used unless a test says why not.
  if (!vi.isMockFunction(saveIpc.checkFolder))
    vi.spyOn(saveIpc, 'checkFolder').mockResolvedValue({
      fileCount: 2,
      bytes: 2048,
    })
  vi.spyOn(saveIpc, 'discover').mockResolvedValue([])
  vi.spyOn(cloudIpc, 'view').mockRejectedValue('cloud_closed')
  return render(
    <AppearanceContext.Provider
      value={{
        appearance: { ...fallbackAppearance, resolvedThemeId: theme },
        isPending: false,
        isError: false,
        replace: () => {},
      }}
    >
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <GameSaves game={game} />
      </QueryClientProvider>
    </AppearanceContext.Provider>,
  )
}

it('with no folder there is only the card, and a typed path still needs its approval', async () => {
  const create = vi.spyOn(saveIpc, 'create').mockResolvedValue('new')
  show({ ...base, profiles: [] })
  expect(await screen.findByText('No save location yet')).toBeVisible()
  expect(screen.queryByRole('group', { name: 'Save folders' })).toBeNull()
  expect(screen.queryByText(/No save folder for this game yet/)).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
  fireEvent.click(screen.getByRole('button', { name: 'Type exact paths' }))
  fireEvent.change(screen.getByLabelText(/^Exact files or folders/), {
    target: { value: 'E:\\Made up\\Saves' },
  })
  const add = screen.getByRole('button', { name: 'Add profile' })
  expect(add).toBeDisabled()
  // The path is looked at first; there is nothing to approve until it can be used.
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.click(
    await screen.findByRole('switch', { name: /^I checked these/ }),
  )
  fireEvent.click(add)
  // What is hidden keeps its safe default: the whole game, everything in the folder.
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      'g1',
      'Saves',
      [
        {
          path: 'E:\\Made up\\Saves',
          filters: { extensions: [], include: [], exclude: [] },
        },
      ],
      null,
    ),
  )
})

it('shows the folder with Open, Change… and Remove, and none of the old form', async () => {
  show(base)
  const folders = await screen.findByRole('group', { name: 'Save folders' })
  for (const name of ['Open', 'Change', 'Remove'])
    expect(
      within(folders).getByRole('button', {
        name: `${name} E:\\Made up\\Saves`,
      }),
    ).toBeEnabled()
  expect(document.querySelector('select, textarea, details')).toBeNull()
  expect(document.querySelector('input[type="checkbox"]')).toBeNull()
  expect(document.body).not.toHaveTextContent(
    /source attribution|\broots?\b|descendants|revalidate/i,
  )
})

it('Restore… opens the copies, and a restore asks for a closed game first', async () => {
  const restore = vi.spyOn(saveIpc, 'restore').mockResolvedValue('job')
  show(base)
  fireEvent.click(await screen.findByRole('button', { name: 'Restore…' }))
  const folders = screen.getByRole('group', { name: 'Save folders' })
  const list = within(folders).getByRole('list', { name: 'Copies' })
  const rows = within(list).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Restore…' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(/safety copy/i)).toBeVisible()
  const go = within(dialog).getByRole('button', { name: 'Restore' })
  expect(go).toBeDisabled()
  expect(restore).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('switch'))
  fireEvent.click(go)
  await waitFor(() => expect(restore).toHaveBeenCalledWith('old'))
})

it('the keyboard goes to the newest copy, and back to its button when the question is closed', async () => {
  show(base)
  fireEvent.click(await screen.findByRole('button', { name: 'Restore…' }))
  const first = within(
    within(screen.getByRole('group', { name: 'Save folders' })).getByRole(
      'list',
      { name: 'Copies' },
    ),
  ).getAllByRole('button', { name: 'Restore…' })[0]!
  await waitFor(() => expect(first).toHaveFocus())
  fireEvent.click(first)
  const dialog = await screen.findByRole('dialog')
  const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
  expect(cancel).toHaveFocus()
  fireEvent.click(cancel)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(first).toHaveFocus()
})

it('a missing folder is said at the top, and Change… asks to approve the new one', async () => {
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\Made up\\New')
  show(base, ['r1'])
  expect(await screen.findByText('Save folder missing')).toBeVisible()
  expect(screen.queryByText('Protected')).toBeNull()
  expect(screen.getByText(/This folder can’t be found/)).toBeVisible()
  expect(screen.queryByRole('button', { name: /^Open / })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Change / }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('E:\\Made up\\New')).toBeVisible()
  expect(within(dialog).getByText('2 files in it now · 2 KB')).toBeVisible()
  expect(
    within(dialog).getByRole('button', { name: 'Use this folder' }),
  ).toBeDisabled()
})

it('says Protected only when the folder in use really has its last backup', async () => {
  const [now] = base.profiles
  const shown = show(base)
  expect(await screen.findByRole('group', { name: 'Protected' })).toBeVisible()
  shown.unmount()
  // Its last backup was not made: the copies are older than the saves.
  const over = show({
    ...base,
    sizeSkips: [{ profileId: 'p1', sizeBytes: 9, limitBytes: 1, skippedAt: 1 }],
  })
  expect(
    await screen.findByText('Last backup skipped: over the size limit'),
  ).toBeVisible()
  expect(screen.queryByText('Protected')).toBeNull()
  over.unmount()
  // Another folder is in use now; only the old one has copies.
  show({
    ...base,
    profiles: [
      { ...now!, profile: { ...now!.profile, id: 'old', active: false } },
      { ...now!, history: [], bytes: 0 },
    ],
  })
  expect(await screen.findByText('Not backed up yet')).toBeVisible()
  expect(screen.queryByText('Protected')).toBeNull()
})

it('a folder that can’t be used is refused before any approval, and another one can be chosen', async () => {
  vi.spyOn(manualIpc, 'pickFolder')
    .mockResolvedValueOnce('E:\\')
    .mockResolvedValueOnce('E:\\Made up\\New')
  const check = vi
    .spyOn(saveIpc, 'checkFolder')
    .mockRejectedValueOnce('save_root_drive')
    .mockResolvedValue({ fileCount: 0, bytes: 0 })
  const create = vi.spyOn(saveIpc, 'create')
  show(base)
  fireEvent.click(await screen.findByRole('button', { name: /^Change / }))
  const refused = await screen.findByRole('dialog', {
    name: 'This folder can’t be used',
  })
  expect(within(refused).getByRole('alert')).toHaveTextContent(
    'This is a whole drive.',
  )
  expect(within(refused).queryByRole('switch')).toBeNull()
  expect(
    within(refused)
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual(expect.arrayContaining([expect.stringContaining('Cancel')]))
  expect(
    within(refused).queryByRole('button', { name: 'Use this folder' }),
  ).toBeNull()
  fireEvent.click(
    within(refused).getByRole('button', { name: 'Choose another folder' }),
  )
  const next = await screen.findByRole('dialog', {
    name: 'Use this folder for Ashen Gate?',
  })
  expect(within(next).getByText(/^It is empty right now/)).toBeVisible()
  expect(within(next).getByRole('switch')).not.toBeChecked()
  expect(check).toHaveBeenLastCalledWith(
    'g1',
    {
      path: 'E:\\Made up\\New',
      filters: { extensions: [], include: [], exclude: [] },
    },
    [],
  )
  expect(create).not.toHaveBeenCalled()
})

it('a turned-off profile cannot back up, and keeps its copies', async () => {
  const off = structuredClone(base)
  off.profiles[0]!.profile.active = false
  show(off)
  expect(await screen.findByText('Not backed up any more')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Back up now' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Use again…' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Copies (2)' })).toBeEnabled()
})

it('a restore that stopped can be recovered from the game’s own page', async () => {
  const recover = vi.spyOn(saveIpc, 'recover').mockResolvedValue(undefined)
  show({
    ...base,
    jobs: [
      {
        id: 'job',
        profileId: 'p1',
        snapshotId: 'old',
        safetyId: 'new',
        createdAt: 1,
        state: 'needs_recovery',
        errorCode: null,
      },
    ],
  })
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover originals…' }),
  )
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('switch'))
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Recover originals' }),
  )
  await waitFor(() => expect(recover).toHaveBeenCalledWith('job'))
})

it('a damaged copy is said in plain words', async () => {
  vi.spyOn(saveIpc, 'verify').mockRejectedValue('save_content_corrupt')
  show(base)
  fireEvent.click(await screen.findByRole('button', { name: 'Restore…' }))
  fireEvent.click(screen.getAllByRole('button', { name: 'Check' })[0]!)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Try an earlier one',
  )
})
