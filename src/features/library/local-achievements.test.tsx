import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalAchievements } from './local-achievements'
import {
  localAchievementIpc as ipc,
  type LocalView,
} from '@/lib/local-achievement-ipc'
const fixture: LocalView = {
  gameTitles: { game: 'Synthetic game' },
  items: {},
  audit: [],
  packs: [
    {
      removed: false,
      pack: {
        id: 'local-pack-test',
        name: 'Test pack',
        version: 1,
        author: 'Fixture',
        apiVersion: 2,
        compatibleGames: [{ sourceInstanceId: 'fixture', externalId: 'game' }],
        observations: [
          {
            id: 'stats',
            label: 'Stats JSON',
            reason: 'Read collectible count',
            format: 'json',
            profileSelector: '/profile',
            maxAgeSeconds: 60,
          },
        ],
        rules: [
          {
            id: 'win',
            name: 'Win',
            description: 'Synthetic',
            hidden: false,
            icon: 'trophy',
            version: 1,
            condition: { kind: 'manual' },
            progress: null,
          },
        ],
      },
    },
  ],
  bindings: [
    {
      id: 'local-binding-test',
      packId: 'local-pack-test',
      gameId: 'game',
      profile: 'alpha',
      enabled: false,
      grantsJson: '{}',
      generation: 1,
      status: 'ungranted',
      lastEvaluatedAt: null,
      custom: true,
    },
  ],
}
afterEach(() => vi.restoreAllMocks())
function show(gameId?: string) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <LocalAchievements gameId={gameId} />
    </QueryClientProvider>,
  )
}
it('requires explicit approval and invalidates it when an exact path changes', async () => {
  vi.spyOn(ipc, 'view').mockResolvedValue(fixture)
  const configure = vi.spyOn(ipc, 'configure').mockResolvedValue()
  show('game')
  fireEvent.click(await screen.findByText(/CUSTOM · Test pack/))
  const approve = screen.getByRole('button', {
    name: 'Approve files and enable',
  })
  expect(approve).toBeDisabled()
  fireEvent.change(screen.getByLabelText(/Stats JSON/), {
    target: { value: 'C:\\Fixture\\stats.json' },
  })
  fireEvent.click(screen.getByLabelText(/I approve only these exact files/))
  expect(approve).toBeEnabled()
  fireEvent.change(screen.getByLabelText(/Stats JSON/), {
    target: { value: 'C:\\Fixture\\other.json' },
  })
  expect(approve).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/I approve only these exact files/))
  fireEvent.click(approve)
  await waitFor(() =>
    expect(configure).toHaveBeenCalledWith(
      'local-binding-test',
      { stats: 'C:\\Fixture\\other.json' },
      true,
      true,
    ),
  )
})
it('revokes without reading or evaluating and requires confirmation for custom unlock', async () => {
  vi.spyOn(ipc, 'view').mockResolvedValue(fixture)
  const configure = vi.spyOn(ipc, 'configure').mockResolvedValue()
  const unlock = vi.spyOn(ipc, 'unlock').mockResolvedValue()
  const evaluate = vi.spyOn(ipc, 'evaluate').mockResolvedValue()
  show('game')
  fireEvent.click(await screen.findByText(/CUSTOM · Test pack/))
  fireEvent.click(
    screen.getByRole('button', { name: 'Disable and revoke files' }),
  )
  await waitFor(() =>
    expect(configure).toHaveBeenCalledWith(
      'local-binding-test',
      {},
      false,
      false,
    ),
  )
  expect(evaluate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Rules and unlock explanations'))
  fireEvent.click(
    screen.getByRole('button', { name: 'Unlock custom achievement' }),
  )
  expect(unlock).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm custom unlock' }))
  await waitFor(() =>
    expect(unlock).toHaveBeenCalledWith('local-binding-test', 'win'),
  )
})
it('retains the library when pack loading fails and offers retry', async () => {
  vi.spyOn(ipc, 'view').mockRejectedValue('database_unavailable')
  show()
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'could not be read',
  )
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
})
it('renders malformed grant state without inferring permission', async () => {
  vi.spyOn(ipc, 'view').mockResolvedValue({
    ...fixture,
    bindings: [{ ...fixture.bindings[0]!, grantsJson: 'null' }],
  })
  show('game')
  fireEvent.click(await screen.findByText(/CUSTOM · Test pack/))
  expect(
    screen.getByRole('button', { name: 'Approve files and enable' }),
  ).toBeDisabled()
})

it('shows game identity, author, refresh policy and hidden rule state', async () => {
  const copy = structuredClone(fixture)
  copy.packs[0]!.pack.rules[0]!.hidden = true
  vi.spyOn(ipc, 'view').mockResolvedValue(copy)
  show('game')
  fireEvent.click(await screen.findByText(/CUSTOM · Test pack/))
  expect(screen.getByText(/Game: Synthetic game/)).toBeInTheDocument()
  expect(
    screen.getByText(/Manual and tracked-session-end refresh only/),
  ).toBeInTheDocument()
  fireEvent.click(screen.getByText('Rules and unlock explanations'))
  expect(screen.getByText('Hidden local achievement')).toBeInTheDocument()
  expect(screen.queryByText('Win')).not.toBeInTheDocument()
})

it('keeps revocation available for a corrupt pack', async () => {
  vi.spyOn(ipc, 'view').mockResolvedValue({ ...fixture, packs: [] })
  const revoke = vi.spyOn(ipc, 'configure').mockResolvedValue()
  show('game')
  fireEvent.click(
    await screen.findByRole('button', { name: 'Revoke inaccessible pack' }),
  )
  await waitFor(() =>
    expect(revoke).toHaveBeenCalledWith('local-binding-test', {}, false, false),
  )
})

it('loads an older explanation on demand instead of treating a bounded recent list as complete', async () => {
  const copy = structuredClone(fixture)
  copy.items['local-binding-test'] = [
    {
      id: 'win',
      name: 'Win',
      description: 'Synthetic',
      hidden: false,
      state: 'unlocked',
      evidenceKind: 'local',
      userCorrected: false,
      unlockedAt: 1,
      globalPercent: null,
      progressCurrent: 10,
      progressTarget: 10,
      iconPath: null,
      iconLockedPath: null,
      builtinIcon: null,
      grade: null,
      points: null,
      hardcoreUnlockedAt: null,
      badge: null,
    },
  ]
  vi.spyOn(ipc, 'view').mockResolvedValue(copy)
  const explanation = vi.spyOn(ipc, 'explanation').mockResolvedValue({
    id: 'audit',
    bindingId: 'local-binding-test',
    achievementId: 'win',
    packVersion: 1,
    ruleVersion: 1,
    summary: 'Two stable fixture observations.',
    evidenceHash: 'a'.repeat(64),
    observedAt: 1,
  })
  show('game')
  fireEvent.click(await screen.findByText(/CUSTOM · Test pack/))
  fireEvent.click(screen.getByText('Rules and unlock explanations'))
  expect(explanation).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Why did this unlock?'))
  expect(
    await screen.findByText('Two stable fixture observations.'),
  ).toBeInTheDocument()
  expect(explanation).toHaveBeenCalledWith('local-binding-test', 'win')
})
