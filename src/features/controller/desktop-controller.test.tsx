import { act, render, screen, waitFor } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { couchIpc, defaultCouchSettings } from '@/lib/couch-ipc'
import { libraryIpc } from '@/lib/ipc'
import { desktopBack, resetControllerAnnouncement } from './desktop-controller'
import { emitAction, emitActivity } from './input'

describe('controller on the desktop', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    resetControllerAnnouncement()
    vi.spyOn(couchIpc, 'state').mockResolvedValue({
      preferences: defaultCouchSettings,
      fullscreen: false,
    })
    vi.spyOn(couchIpc, 'fullscreen').mockImplementation(async (value) => value)
    vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
    vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
    vi.spyOn(libraryIpc, 'page').mockResolvedValue({
      revision: 1,
      total: 0,
      items: [],
    })
  })

  async function desktop() {
    render(
      <App history={createMemoryHistory({ initialEntries: ['/library'] })} />,
    )
    await screen.findByRole('navigation', { name: 'Library' })
  }

  it('says once per session that a controller is connected', async () => {
    await desktop()
    act(() => emitActivity())
    expect(await screen.findByText('Controller connected')).toBeVisible()
    expect(screen.getByText('Press ≡ to switch to Shadow Mode')).toBeVisible()
    act(() => emitActivity())
    expect(screen.getAllByText('Controller connected')).toHaveLength(1)
  })

  it('switches to Shadow Mode with ≡ and does nothing else', async () => {
    await desktop()
    act(() => emitAction('down'))
    act(() => emitAction('confirm'))
    expect(couchIpc.fullscreen).not.toHaveBeenCalled()
    act(() => emitAction('menu'))
    await waitFor(() => expect(couchIpc.fullscreen).toHaveBeenCalledWith(true))
    expect(
      await screen.findByRole('navigation', { name: 'Shadow Mode' }),
    ).toBeVisible()
  })
})

describe('B on the desktop', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  function dialog(onCancel: () => void, withBack: boolean) {
    const element = document.createElement('dialog')
    element.setAttribute('open', '')
    if (withBack) {
      const back = document.createElement('button')
      back.hidden = true
      back.dataset.couchBack = ''
      back.addEventListener('click', onCancel)
      element.append(back)
    } else {
      element.addEventListener('cancel', (event) => {
        event.preventDefault()
        onCancel()
      })
    }
    document.body.append(element)
    return element
  }

  it('closes only the topmost dialog per press', () => {
    const outer = vi.fn()
    const inner = vi.fn()
    dialog(outer, true)
    const top = dialog(inner, true)
    const field = document.createElement('input')
    top.append(field)
    field.focus()
    desktopBack()
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })

  it('cancels a plain dialog the way Esc would', () => {
    const cancel = vi.fn()
    dialog(cancel, false)
    desktopBack()
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('sends Esc to a focused menu when no dialog is open', () => {
    const menu = document.createElement('div')
    const item = document.createElement('button')
    menu.append(item)
    document.body.append(menu)
    const keys: string[] = []
    menu.addEventListener('keydown', (event) => keys.push(event.key))
    item.focus()
    desktopBack()
    expect(keys).toEqual(['Escape'])
  })
})
