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
it('installs a chosen file turned off, only after the button is pressed', async () => {
  vi.spyOn(extensionIpc, 'pickPackage').mockResolvedValue(
    'C:\\Synthetic\\fixture.shadowext',
  )
  const install = vi.spyOn(extensionIpc, 'install').mockResolvedValue()
  show([])
  expect(await screen.findByText('No extensions yet')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Choose file…' }))
  expect(await screen.findByText('fixture.shadowext')).toBeVisible()
  expect(install).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Check and install' }))
  await waitFor(() =>
    expect(install).toHaveBeenCalledWith(
      'C:\\Synthetic\\fixture.shadowext',
      null,
    ),
  )
  expect(await screen.findByText(/Installed, and turned off/)).toBeVisible()
})
it('requires both permission selection and explicit confirmation before enabling', async () => {
  const configure = vi.spyOn(extensionIpc, 'configure').mockResolvedValue()
  show()
  await screen.findByRole('heading', { name: 'Synthetic fixture' })
  fireEvent.click(screen.getByRole('button', { name: 'Permissions' }))
  const enable = screen.getByRole('button', { name: 'Save and turn on' })
  expect(enable).toBeDisabled()
  fireEvent.click(screen.getByRole('switch', { name: /^Add games/ }))
  expect(enable).toBeDisabled()
  fireEvent.click(screen.getByRole('switch', { name: /^I approve/ }))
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
it('turns off at once and asks before removing', async () => {
  const configure = vi.spyOn(extensionIpc, 'configure').mockResolvedValue()
  const remove = vi.spyOn(extensionIpc, 'remove').mockResolvedValue()
  show([{ ...fixture, enabled: true, grants: ['source_observations'] }])
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
  await waitFor(() =>
    expect(configure).toHaveBeenCalledWith('ext-fixture', [], {}, false, false),
  )
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Remove…' })).toBeEnabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
  await waitFor(() => expect(remove).toHaveBeenCalledWith('ext-fixture'))
})
it('shows corrupt manifest recovery without offering execution', async () => {
  show([{ ...fixture, manifest: null, errorCode: 'invalid_manifest' }])
  expect(
    await screen.findByText(/can’t be read, so it can’t run/),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Permissions' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Remove…' })).toBeEnabled()
})
it('says why an install failed and keeps the chosen file', async () => {
  vi.spyOn(extensionIpc, 'pickPackage').mockResolvedValue(
    'C:\\fixture.shadowext',
  )
  vi.spyOn(extensionIpc, 'install').mockRejectedValue('imports_denied')
  show([])
  fireEvent.click(screen.getByRole('button', { name: 'Choose file…' }))
  fireEvent.click(
    await screen.findByRole('button', { name: 'Check and install' }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent('imports_denied')
  expect(screen.getByText('fixture.shadowext')).toBeVisible()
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
