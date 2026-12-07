import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { achievementIpc, type AchievementDetails } from '@/lib/achievement-ipc'
import { AchievementPanel } from './achievement-panel'

const official: AchievementDetails = {
  gameId: 'game',
  selectionMode: 'auto',
  providerId: 'steam-achievements',
  providerName: 'Steam Achievements',
  providerKind: 'official',
  providers: [
    {
      id: 'steam-achievements',
      name: 'Steam Achievements',
      kind: 'official',
      availability: 'available',
      message: 'Available',
      cached: true,
    },
    {
      id: 'local-achievements',
      name: 'Local Achievements',
      kind: 'local',
      availability: 'available',
      message: 'Configured',
      cached: true,
    },
  ],
  sync: {
    state: 'completed',
    completeness: 'complete',
    errorCode: null,
    errorMessage: null,
    lastAttemptAt: 1_700_000_000_000,
    lastSuccessAt: 1_700_000_000_000,
  },
  total: 3,
  unlocked: 1,
  completionPercent: 100 / 3,
  message: 'Cached achievements are available offline.',
  items: [
    {
      id: 'open-door',
      name: 'Open the Door',
      description: 'Enter the first room.',
      hidden: false,
      state: 'unlocked',
      evidenceKind: 'official',
      userCorrected: false,
      unlockedAt: 1_700_000_000_000,
      globalPercent: 82.5,
      progressCurrent: null,
      progressTarget: null,
      iconPath: null,
      iconLockedPath: null,
    },
    {
      id: 'secret',
      name: 'Spoiler Name',
      description: 'Spoiler description.',
      hidden: true,
      state: 'locked',
      evidenceKind: 'official',
      userCorrected: false,
      unlockedAt: null,
      globalPercent: 4.2,
      progressCurrent: null,
      progressTarget: null,
      iconPath: null,
      iconLockedPath: null,
    },
    {
      id: 'unknown',
      name: 'Clouded',
      description: null,
      hidden: false,
      state: 'unknown',
      evidenceKind: 'official',
      userCorrected: false,
      unlockedAt: null,
      globalPercent: null,
      progressCurrent: 2,
      progressTarget: 5,
      iconPath: null,
      iconLockedPath: null,
    },
  ],
}

beforeEach(() => {
  vi.spyOn(achievementIpc, 'details').mockResolvedValue(official)
})
afterEach(() => vi.restoreAllMocks())

function show(store?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <AchievementPanel gameId="game" store={store} />
    </QueryClientProvider>,
  )
  return client
}

it('renders cached official progress without exposing locked hidden details', async () => {
  show()
  expect(await screen.findByText('1 / 3')).toBeVisible()
  expect(screen.getByText(/33[,.]3% complete/)).toBeVisible()
  expect(screen.getByText('Hidden achievement')).toBeVisible()
  expect(screen.queryByText('Spoiler Name')).not.toBeInTheDocument()
  expect(screen.queryByText('Spoiler description.')).not.toBeInTheDocument()
  expect(screen.getByText(/Global rarity unavailable/)).toBeVisible()
  expect(screen.queryByText(/Correct to/)).not.toBeInTheDocument()
})

it('filters rare achievements without treating missing rarity as zero', async () => {
  show()
  await screen.findByText('Open the Door')
  fireEvent.click(screen.getByRole('button', { name: /^Rare/ }))
  expect(screen.getByText('Hidden achievement')).toBeVisible()
  expect(screen.queryByText('Open the Door')).not.toBeInTheDocument()
  expect(screen.queryByText('Clouded')).not.toBeInTheDocument()
})

it('counts every filter, including Hidden, and sorts rarest first with unknown rarity last (H1)', async () => {
  show()
  await screen.findByText('Open the Door')
  const bar = screen.getByLabelText('Achievement filters')
  const names = Array.from(bar.querySelectorAll('button')).map(
    (button) => button.textContent,
  )
  expect(names).toEqual([
    'All 3',
    'Unlocked 1',
    'Locked 1',
    'Hidden 1',
    'Rare 1',
  ])
  fireEvent.change(screen.getByLabelText('Sort'), {
    target: { value: 'rarest' },
  })
  const rows = Array.from(document.querySelectorAll('.achievement-name strong'))
  expect(rows.map((row) => row.textContent)).toEqual([
    'Hidden achievement',
    'Open the Door',
    'Clouded',
  ])
  fireEvent.click(screen.getByRole('button', { name: /^Hidden/ }))
  expect(document.querySelectorAll('.achievement-row')).toHaveLength(1)
})

it('shows when it unlocked and how many players have it on the right (H1)', async () => {
  show()
  await screen.findByText('Open the Door')
  const side = document.querySelectorAll('.achievement-side')[0]!
  expect(side).toHaveTextContent(/Unlocked .*2023/)
  expect(side).toHaveTextContent('82.5% of players')
})

it('persists explicit provider selection and supports returning to Auto', async () => {
  const local = {
    ...official,
    selectionMode: 'explicit' as const,
    providerId: 'local-achievements',
    providerName: 'Local Achievements',
    providerKind: 'local' as const,
  }
  const select = vi
    .spyOn(achievementIpc, 'selectProvider')
    .mockResolvedValueOnce(local)
    .mockResolvedValueOnce(official)
  show()
  const provider = await screen.findByLabelText('Achievement provider')
  expect(provider).toHaveValue('')
  fireEvent.change(provider, { target: { value: 'local-achievements' } })
  await waitFor(() =>
    expect(select).toHaveBeenCalledWith('game', 'local-achievements'),
  )
  expect(provider).toHaveValue('local-achievements')
  fireEvent.change(provider, { target: { value: '' } })
  await waitFor(() => expect(select).toHaveBeenCalledWith('game', null))
})

it('requires review and confirmation for a local user correction', async () => {
  vi.spyOn(achievementIpc, 'details').mockResolvedValue({
    ...official,
    selectionMode: 'explicit',
    providerId: 'local-achievements',
    providerName: 'Local Achievements',
    providerKind: 'local',
    total: 1,
    unlocked: 0,
    completionPercent: 0,
    items: [{ ...official.items[1]!, hidden: false, name: 'Local task' }],
  })
  const correct = vi.spyOn(achievementIpc, 'correct').mockResolvedValue({
    ...official,
    providerId: 'local-achievements',
    providerKind: 'local',
  })
  show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'Correct to unlocked' }),
  )
  const review = screen.getByRole('button', { name: 'Review correction' })
  expect(review).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Reason for correction'), {
    target: { value: 'Verified from the local save' },
  })
  fireEvent.click(review)
  expect(correct).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm correction' }))
  await waitFor(() =>
    expect(correct).toHaveBeenCalledWith(
      'game',
      'local-achievements',
      'secret',
      true,
      'Verified from the local save',
    ),
  )
})

it('shows incomplete cached state and can refresh manually', async () => {
  vi.spyOn(achievementIpc, 'details').mockResolvedValue({
    ...official,
    sync: {
      ...official.sync!,
      state: 'incomplete',
      completeness: 'partial',
      errorCode: 'privacy_restricted',
      errorMessage: 'Player unlock state is unavailable.',
    },
  })
  const refresh = vi
    .spyOn(achievementIpc, 'refresh')
    .mockResolvedValue(official)
  show()
  expect(
    await screen.findByText(
      'This result is incomplete. Existing unlocks were preserved.',
    ),
  ).toBeVisible()
  expect(screen.getByText(/Player unlock state is unavailable/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh achievements' }))
  await waitFor(() => expect(refresh).toHaveBeenCalledWith('game', null))
})

it('a store with no achievements gets a centred card, and the provider picker sits behind Options (C5)', async () => {
  vi.spyOn(achievementIpc, 'details').mockResolvedValue({
    ...official,
    providerId: null,
    providerName: null,
    providerKind: null,
    providers: [],
    sync: null,
    total: 0,
    unlocked: 0,
    completionPercent: null,
    items: [],
    message: 'No achievement provider supports this game yet.',
  })
  show('Epic Games Store')
  expect(
    await screen.findByText('Not available for Epic Games Store games yet'),
  ).toBeVisible()
  expect(screen.getByText(/nothing supports this game yet/)).toBeVisible()
  // The provider picker and the refresh are not the first thing: they are inside a closed Options.
  const options = screen.getByText('Options').closest('details')!
  expect(options.open).toBe(false)
  expect(options).toContainElement(
    screen.getByLabelText('Achievement provider'),
  )
  expect(options).toContainElement(
    screen.getByRole('button', { name: 'Refresh achievements' }),
  )
})
