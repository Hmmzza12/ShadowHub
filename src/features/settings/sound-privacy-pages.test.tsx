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
import { PrivacyPage, SoundPage } from './sound-privacy-pages'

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
  it('keeps the choices and says plainly that sounds come later', async () => {
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    const save = vi.spyOn(uiIpc, 'save').mockImplementation(async (n) => n)
    render(<SoundPage />, { wrapper })
    const volume = await screen.findByRole('slider', { name: 'Volume' })
    await waitFor(() => expect(volume).toHaveAttribute('aria-valuetext', '60%'))
    const where = screen.getByRole('radiogroup', { name: 'Where sounds play' })
    expect(
      within(where).getByRole('radio', { name: 'TV mode only' }),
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
    expect(sample).toBeDisabled()
    expect(sample).toHaveAccessibleDescription(
      'Sounds arrive in a later update. Your choices here are kept for then.',
    )
    // Turning sounds off greys out volume and where.
    fireEvent.click(
      screen.getByRole('switch', { name: 'Play interface sounds' }),
    )
    await waitFor(() => expect(volume).toBeDisabled())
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
    expect(screen.getAllByText('Later update')).toHaveLength(2)
    expect(
      await screen.findByText('No diagnostic entries are available.'),
    ).toBeVisible()
  })
})
