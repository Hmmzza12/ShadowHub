import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { MetadataPanel } from './metadata-panel'
import { MetadataEditor } from './metadata-editor'

afterEach(() => vi.restoreAllMocks())
const fixture: GameDetails = {
  gameId: 'g',
  title: 'Fixture',
  revision: 7,
  collection: null,
  fields: [
    {
      fieldName: 'summary',
      valueJson: '"My offline description"',
      provenanceKind: 'user',
      providerId: null,
      updatedAt: 1,
    },
    {
      fieldName: 'metrics',
      valueJson:
        '[{"kind":"rating","provider":"igdb","value":80,"scale":100,"observedAt":1}]',
      provenanceKind: 'provider',
      providerId: 'igdb',
      updatedAt: 1,
    },
  ],
  artwork: [],
  matches: [],
  refresh: [],
  audit: [],
}
function wrap(node: React.ReactNode) {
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
      {node}
    </QueryClientProvider>,
  )
}

it('renders cached metadata and attributed rating without fetching providers', async () => {
  vi.spyOn(metadataIpc, 'details').mockResolvedValue(fixture)
  const search = vi.spyOn(metadataIpc, 'search')
  wrap(<MetadataPanel gameId="g" />)
  expect(
    await screen.findByText('My offline description', { selector: 'span' }),
  ).toBeVisible()
  expect(screen.getByText('80 / 100')).toBeVisible()
  expect(screen.getByText('Rating · igdb')).toBeVisible()
  expect(screen.queryByText('System requirements')).not.toBeInTheDocument()
  expect(search).not.toHaveBeenCalled()
})
it('favorites a sourceless title without implying ownership', async () => {
  vi.spyOn(metadataIpc, 'details').mockResolvedValue(fixture)
  const save = vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
  wrap(<MetadataPanel gameId="g" />)
  fireEvent.click(await screen.findByLabelText('Favorite'))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      {
        gameId: 'g',
        favorite: true,
        status: null,
        hidden: false,
        updatedAt: 0,
      },
      7,
    ),
  )
})
it('retains independent launch controls while metadata loads or fails', async () => {
  vi.spyOn(metadataIpc, 'details').mockRejectedValue(new Error('unavailable'))
  wrap(
    <MetadataPanel gameId="g">
      <button>Play existing source</button>
    </MetadataPanel>,
  )
  expect(
    screen.getByRole('button', { name: 'Play existing source' }),
  ).toBeVisible()
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Cached details could not be loaded',
  )
  expect(
    screen.getByRole('button', { name: 'Play existing source' }),
  ).toBeVisible()
})
it('uses an emulated platform hint for manual catalogue matching', async () => {
  vi.spyOn(metadataIpc, 'details').mockResolvedValue(fixture)
  const search = vi.spyOn(metadataIpc, 'search').mockResolvedValue([])
  wrap(<MetadataPanel gameId="g" platformHint="playstation-2" />)
  fireEvent.click(await screen.findByText('Fix match / link catalogue'))
  expect(screen.getByText(/playstation-2.*shown first/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(search).toHaveBeenCalledWith('igdb', 'Fixture', 'playstation-2'),
  )
})
it('requires confirmation for explicit clear and preserves its null semantics', async () => {
  const save = vi.spyOn(metadataIpc, 'correct').mockResolvedValue()
  wrap(<MetadataEditor details={fixture} onSaved={async () => {}} />)
  fireEvent.click(screen.getByText('Edit metadata / add missing details'))
  fireEvent.click(screen.getByLabelText(/Explicitly clear/))
  fireEvent.click(screen.getByRole('button', { name: 'Review correction' }))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm correction' }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith('g', 'summary', null, 7),
  )
})
it('rejects negative completion times and keeps unknown controller capabilities', async () => {
  const save = vi.spyOn(metadataIpc, 'correct').mockResolvedValue()
  wrap(<MetadataEditor details={fixture} onSaved={async () => {}} />)
  fireEvent.click(screen.getByText('Edit metadata / add missing details'))
  fireEvent.change(screen.getByLabelText('Field'), {
    target: { value: 'completion_times' },
  })
  fireEvent.change(screen.getByLabelText('Main story (minutes)'), {
    target: { value: '-1' },
  })
  fireEvent.change(screen.getByLabelText('Source / reference'), {
    target: { value: 'Manual reference' },
  })
  fireEvent.submit(
    screen.getByRole('button', { name: 'Review correction' }).closest('form')!,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('positive whole minutes')
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Field'), {
    target: { value: 'controller' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Review correction' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm correction' }))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(JSON.parse(save.mock.calls[0]![2]!)).toMatchObject({
    level: 'unknown',
    adaptiveTriggers: null,
    dualsense: null,
  })
})
