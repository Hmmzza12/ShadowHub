import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { extensionIpc, type ExtensionView } from '@/lib/extension-ipc'
import { ExtensionSettings } from './extension-settings'

afterEach(() => vi.restoreAllMocks())
const fixture: ExtensionView = {
  id: 'ext-fixture',
  manifest: {
    id: 'ext-fixture',
    name: 'Synthetic fixture',
    version: '1.0.0',
    author: 'SHADOW HUB',
    description: 'Synthetic observations only',
    apiVersion: 1,
    runtime: 'wasm32-v1',
    capabilities: ['library_source'],
    permissions: ['source_observations'],
    configuration: {},
  },
  enabled: false,
  grants: [],
  settings: {},
  generation: 1,
  status: 'disabled',
  errorCode: null,
}
function show(items: ExtensionView[] = [fixture]) {
  vi.spyOn(extensionIpc, 'list').mockResolvedValue(items)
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
      <ExtensionSettings />
    </QueryClientProvider>,
  )
}
it('explains empty state and installs a local package without granting execution', async () => {
  const install = vi.spyOn(extensionIpc, 'install').mockResolvedValue()
  show([])
  expect(await screen.findByText(/No extensions installed/)).toBeVisible()
  fireEvent.change(screen.getByLabelText('Local .shadowext package path'), {
    target: { value: 'C:\\Synthetic\\fixture.shadowext' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Install package' }))
  await waitFor(() =>
    expect(install).toHaveBeenCalledWith(
      'C:\\Synthetic\\fixture.shadowext',
      null,
    ),
  )
  expect(await screen.findByRole('status')).toHaveTextContent(
    /installed disabled/,
  )
})
it('requires both permission selection and explicit confirmation before enabling', async () => {
  const configure = vi.spyOn(extensionIpc, 'configure').mockResolvedValue()
  show()
  await screen.findByRole('heading', { name: 'Synthetic fixture' })
  fireEvent.click(screen.getByText('Permissions and non-secret settings'))
  const enable = screen.getByRole('button', { name: 'Save and enable' })
  expect(enable).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/Provide library observations/))
  expect(enable).toBeDisabled()
  fireEvent.click(
    screen.getByLabelText('I approve these permissions for this extension.'),
  )
  fireEvent.click(enable)
  await waitFor(() =>
    expect(configure).toHaveBeenCalledWith(
      'ext-fixture',
      ['source_observations'],
      {},
      true,
      true,
    ),
  )
})
it('revokes immediately and requires separate confirmation for removal', async () => {
  const configure = vi.spyOn(extensionIpc, 'configure').mockResolvedValue()
  const remove = vi.spyOn(extensionIpc, 'remove').mockResolvedValue()
  show([{ ...fixture, enabled: true, grants: ['source_observations'] }])
  fireEvent.click(
    await screen.findByRole('button', { name: 'Disable and revoke' }),
  )
  await waitFor(() =>
    expect(configure).toHaveBeenCalledWith('ext-fixture', [], {}, false, false),
  )
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Remove extension' }),
    ).toBeEnabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Remove extension' }))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }))
  await waitFor(() => expect(remove).toHaveBeenCalledWith('ext-fixture'))
})
it('shows corrupt manifest recovery without offering execution', async () => {
  show([{ ...fixture, manifest: null, errorCode: 'invalid_manifest' }])
  expect(await screen.findByText(/Invalid manifest/)).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Save and enable' }),
  ).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Remove extension' })).toBeEnabled()
})
it('isolates install errors and retains the entered package path', async () => {
  vi.spyOn(extensionIpc, 'install').mockRejectedValue('imports_denied')
  show([])
  fireEvent.change(screen.getByLabelText('Local .shadowext package path'), {
    target: { value: 'C:\\fixture.shadowext' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Install package' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('imports_denied')
  expect(screen.getByLabelText('Local .shadowext package path')).toHaveValue(
    'C:\\fixture.shadowext',
  )
})
it('shows each extension with its permissions as chips and On or Off (H4)', async () => {
  show([
    fixture,
    {
      ...fixture,
      id: 'ext-two',
      enabled: true,
      grants: ['source_observations'],
      manifest: { ...fixture.manifest!, id: 'ext-two', name: 'Second' },
    },
  ])
  await screen.findByRole('heading', { name: 'Second' })
  expect(screen.getByText('Installed · 2')).toBeVisible()
  const chips = screen.getAllByRole('list', { name: 'Permissions' })
  expect(chips).toHaveLength(2)
  expect(chips[0]).toHaveTextContent('Adds games')
  expect(screen.getByText('On')).toBeVisible()
  expect(screen.getByText('Off')).toBeVisible()
})
