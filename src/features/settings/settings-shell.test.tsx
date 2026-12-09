import { createMemoryHistory } from '@tanstack/react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { diagnosticIpc, sourceIpc, steamSettingsIpc } from '@/lib/ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

function configure() {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([])
  vi.spyOn(sourceIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(steamSettingsIpc, 'status').mockResolvedValue({
    state: 'unconfigured',
    steamId: null,
    message: null,
  })
  vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
    entries: [],
    nextCursor: null,
    malformedEntriesSkipped: 0,
  })
}

async function renderAt(path: string) {
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)
  return screen.findByRole('navigation', { name: 'Settings' })
}

afterEach(() => vi.restoreAllMocks())

describe('settings shell (Batch E)', () => {
  it('lists the pages in four groups and marks the open one', async () => {
    configure()
    const nav = await renderAt('/settings')
    expect(
      within(nav)
        .getAllByRole('group')
        .map((group) => group.getAttribute('aria-label')),
    ).toEqual(['GENERAL', 'YOUR DATA', 'ADVANCED', 'ABOUT'])
    expect(
      within(within(nav).getByRole('group', { name: 'YOUR DATA' }))
        .getAllByRole('button')
        .map((item) => item.textContent),
    ).toEqual([
      'Saves & backups',
      'Disk space',
      'Save Guard & Discord Preview',
      'Cloud & devices',
      'Plans & billing',
      'Account & security',
      'Privacy & diagnostics',
    ])
    // Appearance opens first.
    expect(
      within(nav).getByRole('button', { name: 'Appearance' }),
    ).toHaveAttribute('aria-current', 'page')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Appearance' }),
    ).toBeVisible()
  })

  it('lays every row out as the icon, then the name, and marks an unfinished page with a small chip (D73)', async () => {
    configure()
    const nav = await renderAt('/settings')
    const row = within(nav).getByRole('button', {
      name: /^Save Guard & Discord/,
    })
    // Two parts and nothing else: the icon, then the text. Every name starts where every other one does.
    expect([...row.children].map((part) => part.className)).toEqual([
      'sh-settings__icon',
      'sh-settings__text',
    ])
    expect(row.querySelector('.sh-settings__label')!.textContent).toBe(
      'Save Guard & Discord',
    )
    expect(row.querySelector('.sh-settings__tag')!.textContent).toBe('Preview')
    // The whole name is in the tooltip, for when a narrow row cuts it with an ellipsis.
    expect(row).toHaveAttribute('title', 'Save Guard & Discord')
    // Finished pages have no chip.
    expect(
      within(nav)
        .getByRole('button', { name: 'Appearance' })
        .querySelector('.sh-settings__tag'),
    ).toBeNull()
    // The title of the page carries the chip too.
    fireEvent.click(row)
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Save Guard & Discord Preview',
      }),
    ).toBeVisible()
  })

  it('opens a page from the list and from its address', async () => {
    configure()
    const nav = await renderAt('/settings?page=privacy')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Privacy & diagnostics' }),
    ).toBeVisible()
    fireEvent.click(within(nav).getByRole('button', { name: 'Emulators' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Emulators' }),
    ).toBeVisible()
    expect(
      within(nav).getByRole('button', { name: 'Emulators' }),
    ).toHaveAttribute('aria-current', 'page')
  })

  it('finds pages by the settings on them; Enter opens the first; no match says so', async () => {
    configure()
    const nav = await renderAt('/settings?page=appearance')
    const search = within(nav).getByRole('searchbox', {
      name: 'Search settings',
    })
    fireEvent.change(search, { target: { value: 'dead zone' } })
    expect(
      within(nav)
        .getAllByRole('button')
        .filter((item) => item.className.includes('sh-settings__item'))
        .map((item) => item.textContent),
    ).toEqual(['Controllers'])
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Controllers' }),
    ).toBeVisible()
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(within(nav).getByRole('status')).toHaveTextContent(
      'No settings match “zzz”.',
    )
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search).toHaveValue('')
  })

  it('goes back to the Library', async () => {
    configure()
    const nav = await renderAt('/settings?page=nothing-like-this')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Appearance' }),
    ).toBeVisible()
    fireEvent.click(within(nav).getByRole('button', { name: 'Library' }))
    expect(
      await screen.findByRole('searchbox', { name: /Search library/i }),
    ).toBeInTheDocument()
  })
})
