import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { extensionIpc } from '@/lib/extension-ipc'
import { ExtensionActions } from './extension-actions'
afterEach(() => vi.restoreAllMocks())
function show() {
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
      <ExtensionActions gameId="fixture-game" />
    </QueryClientProvider>,
  )
}
it('renders provider text as text and dispatches only the selected typed action', async () => {
  vi.spyOn(extensionIpc, 'actions').mockResolvedValue([
    {
      extensionId: 'ext-fixture',
      actionId: 'inspect-fixture',
      label: 'Inspect fixture',
      provider: 'Fixture',
    },
  ])
  const action = vi
    .spyOn(extensionIpc, 'action')
    .mockResolvedValue('<script>not HTML</script>')
  show()
  await screen.findByText('Extension actions')
  fireEvent.click(screen.getByText('Extension actions'))
  fireEvent.click(
    screen.getByRole('button', { name: 'Inspect fixture (Fixture)' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith(
      'fixture-game',
      'ext-fixture',
      'inspect-fixture',
    ),
  )
  expect(await screen.findByRole('status')).toHaveTextContent(
    '<script>not HTML</script>',
  )
  expect(document.querySelector('script')).toBeNull()
})
it('leaves built-in details alone when extensions are unavailable', async () => {
  vi.spyOn(extensionIpc, 'actions').mockRejectedValue('extension_database')
  const view = show()
  await waitFor(() => expect(extensionIpc.actions).toHaveBeenCalled())
  expect(view.container).toBeEmptyDOMElement()
})
