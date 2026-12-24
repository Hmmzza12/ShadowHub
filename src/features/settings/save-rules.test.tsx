import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import {
  plainPath,
  samePath,
  saveIpc,
  type SaveProfileView,
  type SaveRoot,
  type SaveView,
} from '@/lib/save-ipc'
import { badJsonLine } from './save-rule-data'
import { SaveProfiles } from './save-rules'

const filters = { extensions: ['.sav'], include: [], exclude: [] }
const root = (id: string, path: string): SaveRoot => ({
  id,
  profileId: 'p1',
  path,
  kind: 'directory',
  origin: 'user',
  confidence: 'user',
  filtersJson: JSON.stringify(filters),
})
const profile = (roots: SaveRoot[], autoBackup = true): SaveProfileView => ({
  profile: {
    id: 'p1',
    gameId: 'g1',
    gameSourceId: 's1',
    name: 'Slot A',
    active: true,
    autoBackup,
    createdAt: 1,
  },
  roots,
  history: [],
  bytes: 0,
})
const game = (id: string, title: string) =>
  ({ id, title, sources: [], installations: [] }) as unknown as LibraryItem

afterEach(() => vi.restoreAllMocks())

function show(profiles: SaveProfileView[], missing: string[] = []) {
  vi.spyOn(libraryIpc, 'page').mockImplementation(
    async (_offset, _limit, filter) => {
      const items =
        filter === 'all'
          ? [game('g1', 'Ashen Gate'), game('g2', 'Neon Harbor')]
          : profiles.length
            ? [game('g1', 'Ashen Gate')]
            : []
      return { revision: 1, total: items.length, items } as never
    },
  )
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
  const view: SaveView = {
    profiles,
    jobs: [],
    settings: {
      autoBackup: true,
      keepLatest: 10,
      dailyDays: 30,
      capBytes: null,
    },
    totalBytes: 0,
    busy: false,
    gameTitles: { g1: 'Ashen Gate' },
  }
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SaveProfiles view={view} problem={null} />
    </QueryClientProvider>,
  )
}
const openRow = async (name: RegExp) =>
  fireEvent.click(await screen.findByRole('button', { name }))

it('adds a chosen folder only after its exact path is approved', async () => {
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\Synthetic\\Saves')
  const create = vi.spyOn(saveIpc, 'create').mockResolvedValue('new')
  show([])
  fireEvent.click(
    await screen.findByRole('button', { name: 'Add a save profile' }),
  )
  await openRow(/^Neon Harbor/)
  fireEvent.click(screen.getByRole('button', { name: '+ Add folder…' }))
  const add = await screen.findByRole('button', { name: 'Add profile' })
  expect(add).toBeDisabled()
  fireEvent.click(
    await screen.findByRole('switch', { name: /^I checked these/ }),
  )
  // The chosen folder is shown; its exact path can still be changed behind Advanced.
  expect(screen.queryByLabelText(/^Exact files or folders/)).toBeNull()
  expect(screen.getByText('E:\\Synthetic\\Saves')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
  // Changing the path asks for the approval again.
  fireEvent.change(screen.getByLabelText(/^Exact files or folders/), {
    target: { value: 'E:\\Synthetic\\Other' },
  })
  expect(add).toBeDisabled()
  expect(create).not.toHaveBeenCalled()
  fireEvent.click(
    await screen.findByRole('switch', { name: /^I checked these/ }),
  )
  fireEvent.click(add)
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      'g2',
      'Saves',
      [
        {
          path: 'E:\\Synthetic\\Other',
          filters: { extensions: [], include: [], exclude: [] },
        },
      ],
      null,
    ),
  )
})

it('+ Add folder… refuses a folder that can’t be used at once, and shows no form', async () => {
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\Library')
  vi.spyOn(saveIpc, 'checkFolder').mockRejectedValue('save_root_library')
  show([profile([root('r1', 'E:\\A')])])
  await openRow(/^Ashen Gate/)
  fireEvent.click(screen.getByRole('button', { name: '+ Add folder…' }))
  const refused = await screen.findByRole('dialog', {
    name: 'This folder can’t be used',
  })
  expect(within(refused).getByText('E:\\Library')).toBeVisible()
  expect(within(refused).getByRole('alert')).toHaveTextContent(
    'This folder holds a whole game library',
  )
  fireEvent.click(within(refused).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByRole('button', { name: 'Add profile' })).toBeNull()
})

it('typed paths: the one that can’t be used says why, and nothing can be approved', async () => {
  vi.spyOn(saveIpc, 'checkFolder').mockImplementation(async (_game, root) => {
    if (root.path === 'E:\\Big') throw 'save_folder_too_many_files:5120'
    return { fileCount: 1, bytes: 10 }
  })
  show([profile([root('r1', 'E:\\A')])])
  await openRow(/^Ashen Gate/)
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
  fireEvent.click(screen.getByRole('button', { name: 'Type exact paths' }))
  fireEvent.change(screen.getByLabelText(/^Exact files or folders/), {
    target: { value: 'E:\\Small\nE:\\Big' },
  })
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'E:\\Big: This folder has 5,120 files.',
  )
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add profile' })).toBeNull()
  // Another folder takes the place of that one.
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\Other')
  fireEvent.click(screen.getByRole('button', { name: 'Choose another folder' }))
  expect(
    await screen.findByRole('switch', { name: /^I checked these/ }),
  ).not.toBeChecked()
  expect(screen.getByLabelText(/^Exact files or folders/)).toHaveValue(
    'E:\\Small\nE:\\Other',
  )
})

it('knows a stored path and a found one as the same folder, however Windows writes it', () => {
  expect(samePath('\\\\?\\C:\\Games\\Saves', 'c:/games/saves/')).toBe(true)
  expect(samePath('\\\\?\\UNC\\nas\\saves', '\\\\nas\\saves')).toBe(true)
  expect(samePath('C:\\Games\\Saves', 'C:\\Games\\Saves2')).toBe(false)
  expect(plainPath('\\\\?\\C:\\Games')).toBe('C:\\Games')
})

it('removing the only folder turns the profile off and keeps its copies', async () => {
  const create = vi.spyOn(saveIpc, 'create')
  const configure = vi.spyOn(saveIpc, 'configure').mockResolvedValue()
  show([profile([root('r1', 'E:\\A')])])
  await openRow(/^Ashen Gate/)
  fireEvent.click(screen.getByRole('button', { name: 'Remove E:\\A' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(/copies already made are kept/)).toBeVisible()
  expect(configure).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  await waitFor(() =>
    expect(configure).toHaveBeenCalledWith('p1', 'Slot A', false, true, false),
  )
  expect(create).not.toHaveBeenCalled()
})

it('changing a missing folder keeps the others, their filters and the choice not to back up after playing', async () => {
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\New')
  const calls: unknown[][] = []
  vi.spyOn(saveIpc, 'create').mockImplementation(async (...args) => {
    calls.push(['create', ...args])
    return 'p2'
  })
  vi.spyOn(saveIpc, 'configure').mockImplementation(async (...args) => {
    calls.push(['configure', ...args])
  })
  show([profile([root('r1', 'E:\\A'), root('r2', 'E:\\Gone')], false)], ['r2'])
  expect(await screen.findByText('Folder missing')).toBeVisible()
  await openRow(/^Ashen Gate/)
  fireEvent.click(screen.getByRole('button', { name: 'Change E:\\Gone' }))
  const dialog = await screen.findByRole('dialog')
  const use = within(dialog).getByRole('button', { name: 'Use this folder' })
  expect(use).toBeDisabled()
  fireEvent.click(within(dialog).getByRole('switch'))
  fireEvent.click(use)
  // The old profile is turned off last: if the new one can't be made, the old one goes on.
  await waitFor(() =>
    expect(calls).toEqual([
      [
        'create',
        'g1',
        'Slot A',
        [
          { path: 'E:\\A', filters },
          { path: 'E:\\New', filters },
        ],
        's1',
      ],
      ['configure', 'p2', 'Slot A', true, false, true],
      ['configure', 'p1', 'Slot A', false, false, false],
    ]),
  )
})

it('a new profile that can’t be made leaves the old one on', async () => {
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\New')
  vi.spyOn(saveIpc, 'create').mockRejectedValue('save_root_unavailable')
  const configure = vi.spyOn(saveIpc, 'configure')
  show([profile([root('r1', 'E:\\Gone')])], ['r1'])
  await openRow(/^Ashen Gate/)
  fireEvent.click(
    await screen.findByRole('button', { name: 'Change E:\\Gone' }),
  )
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('switch'))
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Use this folder' }),
  )
  expect(await within(dialog).findByRole('alert')).toBeVisible()
  expect(configure).not.toHaveBeenCalled()
})

it('a backup that can’t find its folder says so and offers to change it', async () => {
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\New')
  vi.spyOn(saveIpc, 'backup').mockRejectedValue('save_path_missing')
  // The folder goes missing after the page looked.
  show([profile([root('r1', 'E:\\Gone')])])
  await openRow(/^Ashen Gate/)
  fireEvent.click(await screen.findByRole('button', { name: 'Back up now' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('switch'))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Back up now' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'This folder can’t be found. Choose where the saves are now.',
  )
  fireEvent.click(within(dialog).getByRole('button', { name: 'Change…' }))
  const next = await screen.findByRole('dialog', {
    name: 'Use this folder for Ashen Gate?',
  })
  expect(within(next).getByText('E:\\New')).toBeVisible()
  // The new folder is approved on its own.
  expect(within(next).getByRole('switch')).not.toBeChecked()
})

it('says which line of a JSON rule is wrong, and the app’s own check has the last word', async () => {
  expect(badJsonLine('{\n  "a": 1\n}')).toBeNull()
  expect(badJsonLine('{\n  "a": 1,\n  "b": \n}')).toBe(4)
  expect(badJsonLine('{\n  "a": [1')).toBe(2)
  show([profile([root('r1', 'E:\\A')])])
  await openRow(/^Ashen Gate/)
  expect(screen.queryByRole('button', { name: 'Use a JSON rule' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
  fireEvent.click(screen.getByRole('button', { name: 'Use a JSON rule' }))
  const text = screen.getByLabelText('Save rule as JSON')
  // The example is in the app's own format, for this game.
  expect(JSON.parse((text as HTMLTextAreaElement).value)).toMatchObject({
    version: 1,
    gameId: 'g1',
  })
  const find = screen.getByRole('button', { name: 'Find folders' })
  fireEvent.change(text, { target: { value: '{\n  "version" 1\n}' } })
  expect(screen.getByRole('alert')).toHaveTextContent('Line 2:')
  expect(find).toBeDisabled()
  vi.mocked(saveIpc.discover).mockRejectedValue('save_definition_game_mismatch')
  fireEvent.change(text, { target: { value: '{"version": 1}' } })
  fireEvent.click(find)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This rule is for another game.',
  )
  expect(saveIpc.discover).toHaveBeenLastCalledWith('g1', '{"version": 1}')
})
