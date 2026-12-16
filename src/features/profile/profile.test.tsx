import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { ProfileAvatar } from './profile-avatar'
import { profileIpc, type ProfileView } from '@/lib/profile-ipc'
import { statsIpc, type StatsView } from '@/lib/stats-ipc'
import { storeIpc } from '@/lib/store-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

const HOUR = 3_600_000

const empty: ProfileView = {
  name: null,
  bio: null,
  rarest: [],
  avatar: {
    kind: 'initials',
    color: 'accent',
    gameId: null,
    artId: null,
    version: 0,
  },
  banner: { kind: 'none', gameId: null, artId: null, version: 0 },
  showcase: [],
  stats: {
    hoursMs: 0,
    games: 0,
    completed: 0,
    achievementsUnlocked: 0,
    achievementsByHand: 0,
  },
}

const shadow: ProfileView = {
  ...empty,
  name: 'Shadow',
  bio: 'Plays slowly, finishes rarely.',
  rarest: [
    {
      gameId: 'a',
      gameTitle: 'Ashen Gate',
      name: 'Ashbearer',
      iconPath: null,
      percent: 1.8,
    },
    {
      gameId: 'b',
      gameTitle: 'Neon Harbor',
      name: 'Lighthouse Keeper',
      iconPath: null,
      percent: 12.4,
    },
  ],
  avatar: { ...empty.avatar, color: 'saves', version: 3 },
  showcase: [
    {
      gameId: 'a',
      title: 'Ashen Gate',
      coverId: null,
      playedMs: 86 * HOUR,
      achievementUnlocked: 12,
      achievementTotal: 40,
      achievementSource: 'official',
    },
  ],
  stats: {
    hoursMs: 1240 * HOUR,
    games: 211,
    completed: 57,
    achievementsUnlocked: 530,
    achievementsByHand: 0,
  },
}

const yearView: StatsView = {
  period: 'year',
  year: 2026,
  playedMs: 412 * HOUR,
  storeExtraMs: 0,
  previousMs: 349 * HOUR,
  gamesPlayed: 38,
  firstTime: 9,
  completed: 9,
  completedPrevious: 6,
  longest: null,
  buckets: [{ key: 9, ms: 70 * HOUR }],
  mostPlayed: [],
  byStore: [{ storeId: 'steam', label: 'Steam', ms: 300 * HOUR }],
  stores: 1,
  years: [2026],
}

function game(id: string, title: string): LibraryItem {
  return {
    id,
    title,
    coverId: `cover-${id}`,
    sources: [],
    installations: [],
  }
}

function configure(profile: ProfileView = empty) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(libraryIpc, 'page').mockResolvedValue({
    revision: 1,
    total: 2,
    unfilteredTotal: 2,
    installedTotal: 0,
    items: [game('a', 'Ashen Gate'), game('b', 'Neon Harbor')],
  } as never)
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
    all: 0,
    recent: 0,
    favorites: 0,
    installed: 0,
    wanted: 0,
    backlog: 0,
    playing: 0,
    completed: 0,
    sources: [],
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(storeIpc, 'count').mockResolvedValue(0)
  vi.spyOn(metadataIpc, 'image').mockRejectedValue('none')
  vi.spyOn(statsIpc, 'pictures').mockRejectedValue('none')
  return vi.spyOn(profileIpc, 'get').mockResolvedValue(profile)
}

const show = (path: string) =>
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)

afterEach(() => vi.restoreAllMocks())

describe('Settings › Profile (D)', () => {
  it('is the real profile: no Preview badge, no sample, and nothing that needs an account is on offer', async () => {
    configure(shadow)
    show('/settings?page=profile')
    expect(await screen.findByRole('heading', { name: 'Shadow' })).toBeVisible()
    // This page, not the Save Guard one beside it in the list, is finished.
    const page = screen.getByRole('region', { name: 'Profile' })
    expect(within(page).queryByText(/preview/i)).toBeNull()
    expect(within(page).queryByText(/sample/i)).toBeNull()
    expect(screen.getByRole('button', { name: 'Profile' })).toBeVisible()
    // The numbers are the real ones; the pinned game shows its hours and achievements.
    const numbers = screen.getByRole('list', { name: 'Your numbers' })
    expect(within(numbers).getByText('1,240 h')).toBeVisible()
    expect(within(numbers).getByText('211')).toBeVisible()
    expect(within(numbers).getByText('57')).toBeVisible()
    expect(within(numbers).getByText('530')).toBeVisible()
    const showcase = screen.getByRole('list', { name: 'Showcase' })
    expect(within(showcase).getByText('Ashen Gate')).toBeVisible()
    expect(
      within(showcase).getByText('86 h · 12 of 40 achievements'),
    ).toBeVisible()
    // Friends, online status, sync and sharing are "after the beta", not controls.
    const note = screen.getByRole('note')
    expect(within(note).getByText('After the beta')).toBeVisible()
    expect(within(note).getByText(/Friends, online status/)).toBeVisible()
    expect(
      screen.queryByRole('button', { name: /friend|share|sync/i }),
    ).toBeNull()
  })

  it('saves a name of up to 32 characters and clears it with an empty one', async () => {
    configure(shadow)
    const setName = vi
      .spyOn(profileIpc, 'setName')
      .mockImplementation(async (name) => ({ ...shadow, name }))
    show('/settings?page=profile')
    const field = await screen.findByLabelText('Name')
    expect(field).toHaveValue('Shadow')
    // 32 characters at most.
    fireEvent.change(field, { target: { value: 'x'.repeat(40) } })
    expect(field).toHaveValue('x'.repeat(32))
    expect(screen.getByText(/32 of 32 characters/)).toBeVisible()
    fireEvent.change(field, { target: { value: '  Dark Hub ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() => expect(setName).toHaveBeenCalledWith('Dark Hub'))
    fireEvent.change(await screen.findByLabelText('Name'), {
      target: { value: '' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() => expect(setName).toHaveBeenLastCalledWith(null))
  })

  it('chooses the picture and the banner: a colour, an image file, or a game', async () => {
    configure(shadow)
    const colour = vi.spyOn(profileIpc, 'setAvatar').mockResolvedValue(shadow)
    const banner = vi.spyOn(profileIpc, 'setBanner').mockResolvedValue(shadow)
    const file = vi.spyOn(profileIpc, 'chooseImage').mockResolvedValue(null)
    show('/settings?page=profile')
    await screen.findByRole('heading', { name: 'Shadow' })
    // A colour of the theme, by name.
    fireEvent.click(screen.getByRole('button', { name: 'Amber' }))
    await waitFor(() =>
      expect(colour).toHaveBeenCalledWith('initials', null, 'warning'),
    )
    // An image file: the Open dialog runs in Rust; cancelling changes nothing.
    fireEvent.click(screen.getAllByRole('button', { name: 'Image file…' })[0]!)
    expect(file).toHaveBeenCalledWith('avatar')
    fireEvent.click(screen.getAllByRole('button', { name: 'Image file…' })[1]!)
    expect(file).toHaveBeenCalledWith('banner')
    // A game's cover for the picture.
    fireEvent.click(screen.getByRole('button', { name: 'A game’s cover…' }))
    const picker = await screen.findByRole('dialog')
    fireEvent.click(
      await within(picker).findByRole('button', { name: /Neon Harbor/ }),
    )
    await waitFor(() =>
      expect(colour).toHaveBeenLastCalledWith('game_cover', 'b', 'saves'),
    )
    // A game's background for the banner.
    fireEvent.click(
      screen.getByRole('button', { name: 'A game’s background…' }),
    )
    const second = await screen.findByRole('dialog')
    fireEvent.click(
      await within(second).findByRole('button', { name: /Ashen Gate/ }),
    )
    await waitFor(() => expect(banner).toHaveBeenCalledWith('game', 'a'))
    // A refusal from the backend is shown, in words.
    colour.mockRejectedValueOnce('That game has no icon yet.')
    fireEvent.click(screen.getByRole('button', { name: 'A game’s icon…' }))
    const third = await screen.findByRole('dialog')
    fireEvent.click(
      await within(third).findByRole('button', { name: /Ashen Gate/ }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That game has no icon yet.',
    )
  })

  it('pins up to three games and removes them', async () => {
    configure(shadow)
    const pin = vi
      .spyOn(profileIpc, 'setShowcase')
      .mockImplementation(async () => shadow)
    show('/settings?page=profile')
    await screen.findByRole('heading', { name: 'Shadow' })
    // The first place is taken: a second game is added after it, and the pinned one is not offered again.
    fireEvent.click(screen.getByRole('button', { name: 'Add game 2' }))
    const picker = await screen.findByRole('dialog')
    expect(
      within(picker).queryByRole('button', { name: /Ashen Gate/ }),
    ).toBeNull()
    fireEvent.click(
      await within(picker).findByRole('button', { name: /Neon Harbor/ }),
    )
    await waitFor(() => expect(pin).toHaveBeenCalledWith(['a', 'b']))
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove Ashen Gate from the showcase',
      }),
    )
    await waitFor(() => expect(pin).toHaveBeenLastCalledWith([]))
  })
})

describe('the name and the picture where the person sees them', () => {
  it('the sidebar card shows the chosen name and opens the profile', async () => {
    configure(shadow)
    show('/')
    const link = (
      await screen.findAllByRole('link', { name: 'Shadow, your profile' })
    )[0]!
    expect(link).toHaveAttribute('href', '/settings?page=profile')
    expect(within(link).getByText('Shadow')).toBeVisible()
    // Round, with the initial on a colour of the theme.
    const avatar = link.querySelector('.sh-avatar')!
    expect(avatar).toHaveClass('sh-avatar--saves')
    expect(avatar).toHaveTextContent('S')
  })

  it('with no name chosen the card keeps saying "This PC"', async () => {
    configure(empty)
    show('/')
    const link = (
      await screen.findAllByRole('link', { name: 'This PC, your profile' })
    )[0]!
    expect(within(link).getByText('This PC')).toBeVisible()
  })

  it('the Welcome greets the person by name', async () => {
    configure(shadow)
    show('/welcome')
    expect(
      await screen.findByRole('heading', { name: 'Welcome back, Shadow' }),
    ).toBeVisible()
  })

  it('the Welcome is unchanged for a person with no name', async () => {
    configure(empty)
    show('/welcome')
    expect(
      await screen.findByRole('heading', { name: 'Welcome to SHADOW HUB' }),
    ).toBeVisible()
  })

  it('the Year in review names the person', async () => {
    configure(shadow)
    vi.spyOn(statsIpc, 'view').mockResolvedValue(yearView)
    show('/discover/year')
    expect(await screen.findByText('Shadow’s year in games.')).toBeVisible()
  })
})

describe('the round picture', () => {
  it('draws a game’s art from the library or the person’s own file, with the initial under it', async () => {
    const art = vi
      .spyOn(metadataIpc, 'image')
      .mockResolvedValue(new ArrayBuffer(8))
    const own = vi
      .spyOn(profileIpc, 'image')
      .mockResolvedValue(new ArrayBuffer(8))
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProfileAvatar
          profile={{
            ...shadow,
            avatar: {
              ...shadow.avatar,
              kind: 'game_cover',
              gameId: 'a',
              artId: 'art-1',
            },
          }}
        />
        <ProfileAvatar
          profile={{
            ...shadow,
            avatar: { ...shadow.avatar, kind: 'image', version: 5 },
          }}
        />
        <ProfileAvatar profile={null} fallbackName="This PC" />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(art).toHaveBeenCalledWith('art-1'))
    await waitFor(() => expect(own).toHaveBeenCalledWith('avatar'))
    const circles = document.querySelectorAll('.sh-avatar')
    expect(circles).toHaveLength(3)
    // Every one keeps the initial (shown while a picture loads, or if there is none), and none has a
    // square corner: the circle is the avatar's own shape.
    expect([...circles].map((c) => c.textContent?.slice(0, 1))).toEqual([
      'S',
      'S',
      'T',
    ])
    expect(circles[2]).toHaveClass('sh-avatar--neutral')
  })
})

describe('bio and rarest achievements', () => {
  it('shows the bio under the name and saves one of up to 120 characters', async () => {
    configure(shadow)
    const setBio = vi
      .spyOn(profileIpc, 'setBio')
      .mockImplementation(async (bio) => ({ ...shadow, bio }))
    show('/settings?page=profile')
    const field = await screen.findByLabelText('Bio')
    const page = screen.getByRole('region', { name: 'Profile' })
    expect(
      within(page).getAllByText('Plays slowly, finishes rarely.')[0],
    ).toBeVisible()
    fireEvent.change(field, { target: { value: 'y'.repeat(200) } })
    expect(field).toHaveValue('y'.repeat(120))
    expect(screen.getByText(/120 of 120 characters/)).toBeVisible()
    fireEvent.change(field, { target: { value: '  Back at nine ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save bio' }))
    await waitFor(() => expect(setBio).toHaveBeenCalledWith('Back at nine'))
    fireEvent.change(await screen.findByLabelText('Bio'), {
      target: { value: '' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save bio' }))
    await waitFor(() => expect(setBio).toHaveBeenLastCalledWith(null))
  })

  it('lists the rarest unlocked achievements with their game and share of players, and hides the card when there are none', async () => {
    configure(shadow)
    const first = show('/settings?page=profile')
    const list = await screen.findByRole('list', {
      name: 'Rarest achievements',
    })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]!).getByText('Ashbearer')).toBeVisible()
    expect(
      within(rows[0]!).getByText('Ashen Gate · 1.8% of players'),
    ).toBeVisible()
    expect(
      within(rows[1]!).getByText(/Neon Harbor · 12% of players/),
    ).toBeVisible()
    first.unmount()
    vi.restoreAllMocks()
    configure(empty)
    show('/settings?page=profile')
    await screen.findByRole('heading', { name: 'This PC' })
    expect(
      screen.queryByRole('list', { name: 'Rarest achievements' }),
    ).toBeNull()
    expect(screen.queryByText('Rarest achievements')).toBeNull()
  })
})
