import { createMemoryHistory } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { steamSettingsIpc, type SteamSettingsStatus } from '@/lib/ipc'

const unconfigured: SteamSettingsStatus = {
  state: 'unconfigured',
  steamId: null,
  message: null,
}

function configureSettings(status: SteamSettingsStatus = unconfigured) {
  vi.spyOn(steamSettingsIpc, 'status').mockResolvedValue(status)
  const save = vi
    .spyOn(steamSettingsIpc, 'save')
    .mockImplementation(async (steamId) => ({
      state: 'configured',
      steamId,
      message: null,
    }))
  const remove = vi
    .spyOn(steamSettingsIpc, 'remove')
    .mockResolvedValue(unconfigured)
  return { save, remove }
}

function renderSettings() {
  return render(
    <App history={createMemoryHistory({ initialEntries: ['/settings'] })} />,
  )
}

describe('Steam settings', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('reports configured state without displaying the stored secret', async () => {
    configureSettings({
      state: 'configured',
      steamId: '76561198000000000',
      message: null,
    })
    renderSettings()

    expect(await screen.findByText('Configured')).toBeVisible()
    expect(screen.getByLabelText('SteamID')).toHaveValue('76561198000000000')
    expect(screen.getByLabelText('Steam Web API key')).toHaveValue('')
    expect(screen.queryByDisplayValue('stored-secret')).not.toBeInTheDocument()
  })

  it('submits both fields and clears the secret input after saving', async () => {
    const { save } = configureSettings()
    renderSettings()
    await screen.findByText('Not configured')

    fireEvent.change(screen.getByLabelText('SteamID'), {
      target: { value: '76561198000000000' },
    })
    fireEvent.change(screen.getByLabelText('Steam Web API key'), {
      target: { value: 'new-secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('76561198000000000', 'new-secret'),
    )
    expect(
      await screen.findByText('Steam credentials saved securely.'),
    ).toBeVisible()
    expect(screen.getByLabelText('Steam Web API key')).toHaveValue('')
  })

  it('requires an explicit second action before removing credentials', async () => {
    const { remove } = configureSettings({
      state: 'configured',
      steamId: '76561198000000000',
      message: null,
    })
    renderSettings()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove credentials' }),
    )
    expect(remove).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }))
    await waitFor(() => expect(remove).toHaveBeenCalledOnce())
    expect(await screen.findByText('Not configured')).toBeVisible()
  })

  it('shows Credential Manager unavailability without enabling save', async () => {
    configureSettings({
      state: 'unavailable',
      steamId: null,
      message: 'Windows Credential Manager is unavailable.',
    })
    renderSettings()

    expect(
      await screen.findByText('Windows Credential Manager is unavailable.'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })
})
