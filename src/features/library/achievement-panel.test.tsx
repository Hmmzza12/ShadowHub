import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { achievementIpc, type AchievementDetails } from '@/lib/achievement-ipc'
import { AchievementPanel } from './achievement-panel'
import { emptyReason, summarize } from './achievement-model'

const base = {
  evidenceKind: 'official' as const,
  userCorrected: false,
  progressCurrent: null,
  progressTarget: null,
  iconPath: null,
  iconLockedPath: null,
  builtinIcon: null,
  grade: null,
  points: null,
  hardcoreUnlockedAt: null,
  badge: null,
}

const official: AchievementDetails = {
  gameId: 'game',
  selectionMode: 'auto',
  mode: 'provider',
  steamAppId: null,
  inSteamLibrary: true,
  steamKey: false,
  canTick: false,
  providerBadge: null,
  canCorrect: false,
  otherTicks: [],
  customs: [],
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
  total: 4,
  unlocked: 1,
  completionPercent: 25,
  message: 'Cached achievements are available offline.',
  items: [
    {
      ...base,
      id: 'open-door',
      name: 'Open the Door',
      description: 'Enter the first room.',
      hidden: false,
      state: 'unlocked',
      unlockedAt: 1_700_000_000_000,
      globalPercent: 82.5,
    },
    {
      ...base,
      id: 'secret',
      name: 'Spoiler Name',
      description: 'Spoiler description.',
      hidden: true,
      state: 'locked',
      unlockedAt: null,
      globalPercent: 4.2,
    },
    {
      ...base,
      id: 'unknown',
      name: 'Clouded',
      description: null,
      hidden: false,
      state: 'unknown',
      unlockedAt: null,
      globalPercent: null,
      progressCurrent: 2,
      progressTarget: 5,
    },
    {
      ...base,
      id: 'herbs',
      name: 'Herbalist',
      description: 'Collect every herb.',
      hidden: false,
      state: 'locked',
      unlockedAt: null,
      globalPercent: 40,
      progressCurrent: 37,
      progressTarget: 50,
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

const names = () =>
  Array.from(document.querySelectorAll('.ach-row__name strong')).map(
    (node) => node.textContent,
  )

it('the header gives the ring, the unlocked count, the rarest you have, where it is from and the next one up (A1)', async () => {
  show()
  expect(
    await screen.findByRole('img', { name: '25% of achievements unlocked' }),
  ).toBeVisible()
  const stats = document.querySelector('.ach-stats')!
  expect(stats).toHaveTextContent('UNLOCKED')
  expect(stats).toHaveTextContent(/1\s*\/ 4/)
  expect(stats).toHaveTextContent('RAREST YOU HAVE')
  expect(stats).toHaveTextContent('82.5%')
  expect(stats).toHaveTextContent('Open the Door')
  expect(stats).toHaveTextContent('FROM')
  // "Next up" is the locked, visible achievement most players have: the hidden one is never it.
  const next = document.querySelector('.ach-next')!
  expect(next).toHaveTextContent('NEXT UP · MOST PLAYERS HAVE IT')
  expect(next).toHaveTextContent('Herbalist')
  expect(next).toHaveTextContent('40% of players')
  expect(next).not.toHaveTextContent('Spoiler')
})

it('a locked hidden achievement shows nothing about itself, only how rare it is', async () => {
  show()
  await screen.findByRole('list', { name: 'Achievements' })
  expect(screen.getByText('Hidden achievement')).toBeVisible()
  expect(screen.getByText('Keep playing to reveal it')).toBeVisible()
  expect(screen.queryByText('Spoiler Name')).not.toBeInTheDocument()
  expect(screen.queryByText('Spoiler description.')).not.toBeInTheDocument()
  expect(screen.getByText('4.2% of players')).toBeVisible()
})

it('counts every filter and sorts rarest first by default, unknown rarity last (A1)', async () => {
  show()
  await screen.findByRole('list', { name: 'Achievements' })
  const bar = screen.getByRole('group', { name: 'Achievement filters' })
  expect(
    Array.from(bar.querySelectorAll('button')).map((b) => b.textContent),
  ).toEqual(['All 4', 'Unlocked 1', 'Locked 2', 'Rare 1', 'Hidden 1'])
  expect(names()).toEqual([
    'Hidden achievement',
    'Herbalist',
    'Open the Door',
    'Clouded',
  ])
  fireEvent.click(screen.getByRole('button', { name: /^Rare/ }))
  expect(names()).toEqual(['Hidden achievement'])
  fireEvent.click(screen.getByRole('button', { name: /^Hidden \d/ }))
  expect(names()).toEqual(['Hidden achievement'])
  fireEvent.click(screen.getByRole('button', { name: /^Unlocked/ }))
  expect(names()).toEqual(['Open the Door'])
  fireEvent.click(screen.getByRole('button', { name: 'Sort' }))
  fireEvent.click(screen.getByRole('option', { name: /^(A to Z|Name)/ }))
  fireEvent.click(screen.getByRole('button', { name: /^All/ }))
  // A to Z follows the real names (the hidden one is "Spoiler Name" underneath), shown as hidden.
  expect(names()).toEqual([
    'Clouded',
    'Herbalist',
    'Open the Door',
    'Hidden achievement',
  ])
})

it('each row shows the unlock date or the progress, and how many players have it', async () => {
  show()
  await screen.findByRole('list', { name: 'Achievements' })
  const rows = Array.from(document.querySelectorAll('.ach-row'))
  const row = (name: string) => rows.find((r) => r.textContent?.includes(name))!
  expect(row('Open the Door')).toHaveTextContent(/Unlocked · .*2023/)
  expect(row('Open the Door')).toHaveTextContent('82.5% of players')
  expect(row('Herbalist')).toHaveTextContent('Locked · 37 / 50')
  expect(row('Herbalist').querySelector('[role=progressbar]')).toHaveAttribute(
    'aria-valuenow',
    '37',
  )
  // A rare one is tagged, and one with no known rarity says nothing about it.
  expect(row('Hidden achievement')).toHaveTextContent('RARE')
  expect(row('Clouded')).not.toHaveTextContent('of players')
})

it('the provider choice and the refresh are inside a small Options menu (A3)', async () => {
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
  const refresh = vi
    .spyOn(achievementIpc, 'refresh')
    .mockResolvedValue(official)
  show()
  await screen.findByRole('list', { name: 'Achievements' })
  expect(screen.queryByText('Achievements come from')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Options' }))
  expect(screen.getByText('Achievements come from')).toBeVisible()
  const automatic = screen.getByRole('menuitemradio', { name: /^Automatic/ })
  expect(automatic).toHaveAttribute('aria-checked', 'true')
  fireEvent.click(
    screen.getByRole('menuitemradio', { name: /Local Achievements/ }),
  )
  await waitFor(() =>
    expect(select).toHaveBeenCalledWith('game', 'local-achievements'),
  )
  fireEvent.click(
    await screen.findByRole('menuitemradio', { name: /^Automatic/ }),
  )
  await waitFor(() => expect(select).toHaveBeenCalledWith('game', null))
  fireEvent.click(screen.getByRole('button', { name: /Refresh now/ }))
  await waitFor(() => expect(refresh).toHaveBeenCalledWith('game', null))
  expect(screen.getByText(/Last read:/)).toBeVisible()
  // Escape closes it.
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByText('Achievements come from')).not.toBeInTheDocument()
})

it('requires review and confirmation for a local user correction', async () => {
  vi.spyOn(achievementIpc, 'details').mockResolvedValue({
    ...official,
    selectionMode: 'explicit',
    providerId: 'local-achievements',
    providerName: 'Local Achievements',
    providerKind: 'local',
    canCorrect: true,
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
  const review = screen.getByRole('button', { name: 'Continue' })
  expect(review).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Why it’s different'), {
    target: { value: 'Verified from the local save' },
  })
  fireEvent.click(review)
  expect(correct).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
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

it('an incomplete read says so and keeps what was there', async () => {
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
  show()
  expect(
    await screen.findByText('Player unlock state is unavailable.'),
  ).toBeVisible()
  expect(names()).toContain('Open the Door')
})

it('a store with no achievements gets one compact card with the real reason, never 0 / 0 (A2)', async () => {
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
  expect(await screen.findByText('No achievements to show')).toBeVisible()
  expect(
    screen.getByText(
      "Achievements for Epic Games Store games aren't available yet.",
    ),
  ).toBeVisible()
  expect(document.body).not.toHaveTextContent('0 / 0')
  expect(document.querySelector('.ach-ring')).toBeNull()
  // No provider, so nothing to choose: no Options at all.
  expect(screen.queryByRole('button', { name: 'Options' })).toBeNull()
})

it('a Steam game Steam has not listed says to start it once, and Options stays for the refresh (A2)', async () => {
  vi.spyOn(achievementIpc, 'details').mockResolvedValue({
    ...official,
    providerId: 'steam-local-achievements',
    providerName: 'Steam (on this PC)',
    providers: [
      {
        id: 'steam-local-achievements',
        name: 'Steam (on this PC)',
        kind: 'official',
        availability: 'available',
        message: 'Available',
        cached: false,
      },
    ],
    sync: {
      state: 'unavailable',
      completeness: 'unknown',
      errorCode: 'provider_unavailable',
      errorMessage:
        "Steam has not listed this game's achievements on this PC yet. Start the game once from Steam, then refresh.",
      lastAttemptAt: Date.now(),
      lastSuccessAt: null,
    },
    total: 0,
    unlocked: 0,
    completionPercent: null,
    items: [],
  })
  show('Steam')
  expect(
    await screen.findByText(/Start the game once from Steam/),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Options' })).toBeVisible()
  expect(document.body).not.toHaveTextContent('0 / 0')
})

it('the reason is said once when the read that just failed gives the same reason', async () => {
  const reason =
    "Steam has not listed this game's achievements on this PC yet. Start the game once from Steam, then refresh."
  vi.spyOn(achievementIpc, 'details').mockResolvedValue({
    ...official,
    providerId: 'steam-local-achievements',
    providers: [
      {
        id: 'steam-local-achievements',
        name: 'Steam (on this PC)',
        kind: 'official',
        availability: 'available',
        message: 'Available',
        cached: false,
      },
    ],
    sync: {
      state: 'unavailable',
      completeness: 'unknown',
      errorCode: 'provider_unavailable',
      errorMessage: reason,
      // An hour ago: the page reads again, and the read fails with the same reason.
      lastAttemptAt: Date.now() - 3_600_000,
      lastSuccessAt: null,
    },
    items: [],
  })
  const refresh = vi.spyOn(achievementIpc, 'refresh').mockRejectedValue(reason)
  show('Steam')
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  await screen.findByText('No achievements to show')
  await waitFor(() => expect(screen.getAllByText(reason)).toHaveLength(1))
})

it('a page on a Steam game reads Steam’s files again when the last read is old, once', async () => {
  const stale = {
    ...official,
    providerId: 'steam-local-achievements',
    providers: [
      {
        id: 'steam-local-achievements',
        name: 'Steam (on this PC)',
        kind: 'official' as const,
        availability: 'available' as const,
        message: 'Available',
        cached: true,
      },
    ],
    sync: { ...official.sync!, lastAttemptAt: Date.now() - 3_600_000 },
  }
  vi.spyOn(achievementIpc, 'details').mockResolvedValue(stale)
  const refresh = vi.spyOn(achievementIpc, 'refresh').mockResolvedValue(stale)
  show('Steam')
  await screen.findByRole('list', { name: 'Achievements' })
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  expect(refresh).toHaveBeenCalledWith('game', null)
})

it('the model names the reason there is nothing, and finds the rarest and the next', () => {
  expect(emptyReason({ ...official, providerId: null, items: [] }, null)).toBe(
    "Achievements aren't available for this game's store yet.",
  )
  expect(
    emptyReason(
      { ...official, items: [], sync: { ...official.sync!, lastAttemptAt: 0 } },
      'Steam',
    ),
  ).toMatch(/not been read/)
  const summary = summarize(official.items)
  expect(summary.rarest?.id).toBe('open-door')
  expect(summary.next?.id).toBe('herbs')
  expect(summary.lastUnlockedAt).toBe(1_700_000_000_000)
  expect(summarize([]).next).toBeNull()
})

describe('a game tracked by hand, from Steam’s public list', () => {
  const locked = {
    ...base,
    id: 'A',
    name: 'Got it',
    description: 'Find all of them.',
    hidden: false,
    state: 'locked' as const,
    evidenceKind: 'official' as const,
    unlockedAt: null,
    globalPercent: 4.1,
  }
  const listed = {
    ...official,
    providerId: 'steam-public-list',
    providerName: 'Steam (public list)',
    providers: [
      {
        id: 'steam-public-list',
        name: 'Steam (public list)',
        kind: 'official' as const,
        availability: 'available' as const,
        message: 'Available.',
        cached: false,
      },
    ],
    mode: 'manual' as const,
    steamAppId: 440,
    inSteamLibrary: false,
    steamKey: false,
    canTick: true,
    providerBadge: null,
    canCorrect: false,
    otherTicks: [],
    total: 1,
    unlocked: 0,
    completionPercent: 0,
    items: [locked],
  }

  it('a click on a row opens its details, and the tick works in both places', async () => {
    const when = Date.UTC(2026, 10, 20, 12)
    const done = {
      ...listed,
      unlocked: 1,
      items: [
        {
          ...locked,
          state: 'unlocked' as const,
          evidenceKind: 'manual' as const,
          unlockedAt: when,
        },
      ],
    }
    vi.spyOn(achievementIpc, 'details').mockResolvedValue(listed)
    const tick = vi.spyOn(achievementIpc, 'tick').mockResolvedValue(done)
    show()
    const list = await screen.findByRole('list', { name: 'Achievements' })
    fireEvent.click(within(list).getByText('Find all of them.'))
    const dialog = await screen.findByRole('dialog', { name: 'Got it' })
    expect(dialog).toHaveTextContent('4.1% of players')
    expect(dialog).toHaveTextContent('Not yet')
    fireEvent.click(within(dialog).getByRole('switch'))
    await waitFor(() =>
      expect(tick).toHaveBeenCalledWith('game', 'A', true, null),
    )
    await waitFor(() => expect(dialog).toHaveTextContent('By you'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(list).toHaveTextContent('By you')
    // The row's own tick does not open the details.
    fireEvent.click(within(list).getByRole('switch'))
    await waitFor(() => expect(tick).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('dialog', { name: 'Got it' })).toBeNull()
  })

  it('says why when the list could not be loaded, and when Steam has none', async () => {
    const failed = {
      ...listed,
      items: [],
      total: 0,
      sync: {
        ...official.sync!,
        completeness: 'unknown' as const,
        errorMessage: 'Too many lists were asked for just now.',
        lastAttemptAt: Date.now(),
      },
    }
    vi.spyOn(achievementIpc, 'details').mockResolvedValue(failed)
    show()
    expect(await screen.findByText(/Too many lists/)).toBeVisible()
    cleanup()
    vi.spyOn(achievementIpc, 'details').mockResolvedValue({
      ...failed,
      sync: {
        ...failed.sync,
        completeness: 'complete' as const,
        errorMessage: null,
      },
    })
    show()
    expect(
      await screen.findByText(/This game has no achievements/),
    ).toBeVisible()
    expect(screen.queryByText(/Add your Steam API key/)).toBeNull()
    // Nor when Steam's own files were asked first, or a read never finished: the key is not what is missing.
    for (const [sync, words] of [
      [{ errorMessage: 'Steam has not listed it.' }, /Steam has not listed/],
      [{ errorMessage: null, state: 'running' }, /not been read/],
    ] as const) {
      cleanup()
      vi.spyOn(achievementIpc, 'details').mockResolvedValue({
        ...failed,
        providerId: 'steam-local-achievements',
        sync: { ...failed.sync, ...sync },
      })
      show()
      expect(await screen.findByText(words)).toBeVisible()
      expect(screen.queryByText(/Add your Steam API key/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Open Settings' })).toBeNull()
    }
  })
})
