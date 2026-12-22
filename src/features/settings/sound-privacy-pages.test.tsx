import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { diagnosticIpc } from '@/lib/ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'
import * as engine from '@/features/sound/engine'
import { PrivacyPage } from './privacy-page'
import { SoundPage } from './sound-page'

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  )
}

afterEach(() => vi.restoreAllMocks())

describe('Sound (Batch E6)', () => {
  it('stores the choices and plays a sample of Shadow Mode’s own sound', async () => {
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    const save = vi.spyOn(uiIpc, 'save').mockImplementation(async (n) => n)
    render(<SoundPage />, { wrapper })
    const volume = await screen.findByRole('slider', { name: 'Volume' })
    await waitFor(() => expect(volume).toHaveAttribute('aria-valuetext', '60%'))
    const where = screen.getByRole('radiogroup', { name: 'Where sounds play' })
    expect(
      within(where).getByRole('radio', { name: 'Shadow Mode only' }),
    ).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(where).getByRole('radio', { name: 'Everywhere' }))
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ soundWhere: 'everywhere' }),
        expect.anything(),
      ),
    )
    expect(screen.getByText('Always muted')).toBeVisible()
    const sample = screen.getByRole('button', { name: /Play a sample/ })
    expect(sample).toBeEnabled()
    expect(sample).toHaveAccessibleDescription(
      'Plays Shadow Mode’s own sound at the volume above.',
    )
    // The sample is Shadow Mode's own sting and ignores "Where", but not the on/off switch.
    const play = vi.spyOn(engine, 'playSound').mockReturnValue(true)
    fireEvent.click(sample)
    expect(play).toHaveBeenCalledWith('shadowEnter', { sample: true })
    // Turning sounds off greys out volume and where.
    fireEvent.click(
      screen.getByRole('switch', { name: 'Play interface sounds' }),
    )
    await waitFor(() => expect(volume).toBeDisabled())
    expect(sample).toBeDisabled()
  })
})

describe('Privacy & diagnostics (Batch E6)', () => {
  it('opens the logs folder and says why when it cannot', async () => {
    vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
      entries: [],
      nextCursor: null,
      malformedEntriesSkipped: 0,
    })
    const open = vi
      .spyOn(diagnosticIpc, 'openFolder')
      .mockRejectedValueOnce(
        'The logs folder is not there yet. It appears once something is logged.',
      )
      .mockResolvedValue()
    render(<PrivacyPage />, { wrapper })
    expect(screen.getByText(/newest 4 MB at most/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Open logs folder' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The logs folder is not there yet.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open logs folder' }))
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    // No crash-reports row until crash reports exist; what leaves this PC is said plainly.
    expect(screen.queryByText('Later update')).toBeNull()
    expect(screen.queryByText('Send crash reports')).toBeNull()
    expect(
      screen.getByText(/keeps only a hash of it for about a day/),
    ).toBeVisible()
    expect(
      await screen.findByText('No diagnostic entries are available.'),
    ).toBeVisible()
  })

  it('says in the beta what the achievement-list server gets, keeps and for how long', () => {
    vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
      entries: [],
      nextCursor: null,
      malformedEntriesSkipped: 0,
    })
    Object.assign(globalThis, { __BETA__: true })
    try {
      render(<PrivacyPage />, { wrapper })
      const row = screen.getByText(/public achievement list is needed/)
      for (const words of [
        'its Steam app number and your Windows language go to SHADOW HUB’s server, hosted on Cloudflare',
        'sees your IP address but doesn’t save it',
        'deleted within 3 hours, and from Cloudflare’s backups after 7 days',
        'Lists are kept for about 37 days at most',
        'No account, game names or play history are sent.',
      ])
        expect(row).toHaveTextContent(words)
    } finally {
      Object.assign(globalThis, { __BETA__: false })
    }
  })

  it('lists every file in the zip before saving, and saves exactly that export', async () => {
    vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
      entries: [],
      nextCursor: null,
      malformedEntriesSkipped: 0,
    })
    const prepare = vi.spyOn(diagnosticIpc, 'prepareExport').mockResolvedValue({
      id: 'export-1',
      fileName: 'SHADOW HUB diagnostics 20261205-1220.zip',
      totalBytes: 4096,
      files: [
        { name: 'README.txt', bytes: 600, what: 'What is in this zip.' },
        { name: 'about.txt', bytes: 200, what: 'The versions.' },
        { name: 'logs/shadow-hub.jsonl', bytes: 3000, what: 'The log.' },
      ],
    })
    const save = vi.spyOn(diagnosticIpc, 'saveExport').mockResolvedValue(true)
    render(<PrivacyPage />, { wrapper })
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Save diagnostics',
    })
    // The list is shown before anything is saved, and nothing was saved yet.
    expect(save).not.toHaveBeenCalled()
    const files = within(dialog).getByRole('list', { name: 'Files in the zip' })
    expect(
      within(files)
        .getAllByRole('listitem')
        .map((item) => item.querySelector('b')?.textContent),
    ).toEqual(['README.txt', 'about.txt', 'logs/shadow-hub.jsonl'])
    expect(within(dialog).getByText(/no saves, accounts, tokens/)).toBeVisible()
    // Cancel is the safe choice and saves nothing.
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save zip…' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('export-1'))
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('stays open when the Save dialog is cancelled, and says when preparing fails', async () => {
    vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
      entries: [],
      nextCursor: null,
      malformedEntriesSkipped: 0,
    })
    const prepare = vi
      .spyOn(diagnosticIpc, 'prepareExport')
      .mockRejectedValueOnce('The logs could not be read.')
      .mockResolvedValue({
        id: 'export-2',
        fileName: 'x.zip',
        totalBytes: 10,
        files: [{ name: 'README.txt', bytes: 10, what: 'About.' }],
      })
    vi.spyOn(diagnosticIpc, 'saveExport').mockResolvedValue(false)
    render(<PrivacyPage />, { wrapper })
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The logs could not be read.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Save diagnostics',
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save zip…' }))
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2))
    expect(
      screen.getByRole('dialog', { name: 'Save diagnostics' }),
    ).toBeVisible()
    expect(screen.queryByRole('status')).toBeNull()
  })
})
