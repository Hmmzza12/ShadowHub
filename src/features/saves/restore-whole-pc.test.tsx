import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RestoreWholePc } from './restore-whole-pc'
import { cloudIpc, type CloudStatus } from '@/lib/cloud-ipc'
import {
  saveIpc as ipc,
  type RestoreBatch,
  type RestoreBatchItem,
  type RestorePreviewItem,
} from '@/lib/save-ipc'

const item = (
  title: string,
  change: RestorePreviewItem['change'],
): RestorePreviewItem => ({
  profileId: `p-${title}`,
  gameId: `g-${title}`,
  gameTitle: title,
  profileName: 'Default',
  currentAt: Date.UTC(2026, 9, 21, 18, 2),
  targetId: change === 'no_version' ? null : `s-${title}`,
  targetAt: change === 'no_version' ? null : Date.UTC(2026, 9, 12, 20, 15),
  change,
  liveChanged: false,
})
const preview = [
  item('Hades', 'change'),
  item('Celeste', 'same'),
  item('Outer Wilds', 'no_version'),
]
const restored: RestoreBatchItem = {
  profileId: 'p-Hades',
  gameTitle: 'Hades',
  profileName: 'Default',
  targetId: 's-Hades',
  targetAt: 1,
  safetyId: 'safety',
  state: 'restored',
  errorCode: null,
}
const batch = (over: Partial<RestoreBatch>): RestoreBatch => ({
  id: 'batch',
  createdAt: 1,
  targetAt: Date.UTC(2026, 9, 12),
  kind: 'restore',
  undoes: null,
  state: 'completed',
  errorCode: null,
  items: [restored],
  canUndo: true,
  ...over,
})
afterEach(() => vi.restoreAllMocks())
function show(
  level: CloudStatus['level'] | null,
  batches: RestoreBatch[] = [],
) {
  if (level)
    vi.spyOn(cloudIpc, 'status').mockResolvedValue({ level } as CloudStatus)
  else vi.spyOn(cloudIpc, 'status').mockRejectedValue('cloud_not_connected')
  vi.spyOn(ipc, 'restoreBatches').mockResolvedValue(batches)
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RestoreWholePc />
    </QueryClientProvider>,
  )
}
function pickDate(source = /^This PC’s backups as of a date/) {
  fireEvent.click(screen.getByRole('radio', { name: source }))
  fireEvent.change(screen.getByLabelText('Date and time'), {
    target: { value: '2026-10-15T12:00' },
  })
}

it('previews every game from local history for free and restores after confirming', async () => {
  show(null)
  const local = vi.spyOn(ipc, 'restoreAtPreview').mockResolvedValue(preview)
  const restore = vi.spyOn(ipc, 'restoreAt').mockResolvedValue(batch({}))
  // Cloud history needs Cloud Plus: the choice is shown but cannot be picked (F3).
  expect(
    (
      screen.getByRole('radio', {
        name: /^Cloud · as of a date/,
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true)
  expect(screen.getByRole('list', { name: 'Steps' }).textContent).toContain(
    '1 · Source',
  )
  pickDate()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  const list = await screen.findByRole('list', { name: 'Restore preview' })
  expect(local).toHaveBeenCalledWith(new Date('2026-10-15T12:00').getTime())
  expect(list.textContent).toContain('Hades (Default): will change')
  expect(list.textContent).toContain('Celeste (Default): already the same')
  expect(list.textContent).toContain(
    'Outer Wilds (Default): no version before that date',
  )
  expect(
    screen.getByText('1 game will change; 2 games unchanged.'),
  ).toBeTruthy()
  expect(restore).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Restore 1 game…' }))
  const dialog = screen.getByRole('alertdialog', {
    name: 'Confirm whole-PC restore',
  })
  expect(dialog.textContent).toContain('A safety copy of every game')
  fireEvent.click(screen.getByRole('button', { name: 'Restore now' }))
  expect(
    await screen.findByText(/Restored 1 game to .*You can undo this restore\./),
  ).toBeTruthy()
})

it('reports a failure part-way that was put back, and offers undo for a finished restore', async () => {
  show(null, [batch({})])
  vi.spyOn(ipc, 'restoreAtPreview').mockResolvedValue(preview)
  vi.spyOn(ipc, 'restoreAt').mockResolvedValue(
    batch({
      state: 'rolled_back',
      canUndo: false,
      items: [
        { ...restored, state: 'rolled_back' },
        {
          ...restored,
          profileId: 'p-B',
          gameTitle: 'Celeste',
          state: 'failed',
          errorCode: 'save_file_busy_or_unavailable',
        },
      ],
    }),
  )
  const undo = vi
    .spyOn(ipc, 'undoRestoreBatch')
    .mockResolvedValue(batch({ id: 'undo', kind: 'undo', canUndo: false }))
  pickDate()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore 1 game…' }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Restore now' }))
  expect(
    await screen.findByText(
      /Celeste \(Default\) could not be restored\. A save file is in use.*The games already restored were put back/,
    ),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Undo this restore' }))
  await waitFor(() => expect(undo).toHaveBeenCalledWith('batch'))
  expect(
    await screen.findByText(
      'Undone: 1 game is back as it was before the restore.',
    ),
  ).toBeTruthy()
})

it('uses the Cloud history only when Plus and asked, and lists games not on this PC', async () => {
  show('plus')
  const local = vi.spyOn(ipc, 'restoreAtPreview').mockResolvedValue(preview)
  const cloud = vi
    .spyOn(cloudIpc, 'restoreAtPreview')
    .mockResolvedValue({ items: preview, notOnThisPc: 2 })
  await waitFor(() =>
    expect(
      (
        screen.getByRole('radio', {
          name: /^Cloud · as of a date/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(false),
  )
  pickDate(/^Cloud · as of a date/)
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  expect(
    await screen.findByText(
      '2 games with Cloud saves are not on this PC and will be skipped.',
    ),
  ).toBeTruthy()
  expect(cloud).toHaveBeenCalled()
  expect(local).not.toHaveBeenCalled()
})

it('counts save profiles when a game has several, and marks unsaved changes (F31, F36)', async () => {
  show(null)
  vi.spyOn(ipc, 'restoreAtPreview').mockResolvedValue([
    { ...item('Alpha', 'change'), profileId: 'p1', liveChanged: true },
    { ...item('Alpha', 'change'), profileId: 'p2', profileName: 'Profile B' },
  ])
  pickDate()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  const list = await screen.findByRole('list', { name: 'Restore preview' })
  expect(list.textContent).toContain(
    'Alpha (Default): will change, current save (changed since',
  )
  expect(list.textContent).toContain(
    'Alpha (Profile B): will change, current from',
  )
  expect(
    screen.getByText('2 save profiles will change; 0 save profiles unchanged.'),
  ).toBeTruthy()
  expect(
    screen.getByRole('button', { name: 'Restore 2 save profiles…' }),
  ).toBeTruthy()
})

it('names save profiles, not games, when a failed restore of one game is put back', async () => {
  show(null)
  vi.spyOn(ipc, 'restoreAtPreview').mockResolvedValue([
    { ...item('Alpha', 'change'), profileId: 'p1' },
    { ...item('Alpha', 'change'), profileId: 'p2', profileName: 'Profile B' },
  ])
  vi.spyOn(ipc, 'restoreAt').mockResolvedValue(
    batch({
      state: 'rolled_back',
      canUndo: false,
      items: [
        {
          ...restored,
          profileId: 'p1',
          gameTitle: 'Alpha',
          state: 'rolled_back',
        },
        {
          ...restored,
          profileId: 'p2',
          gameTitle: 'Alpha',
          profileName: 'Profile B',
          state: 'failed',
          errorCode: 'save_file_busy_or_unavailable',
        },
      ],
    }),
  )
  pickDate()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore 2 save profiles…' }),
  )
  expect(
    screen.getByRole('alertdialog', { name: 'Confirm whole-PC restore' })
      .textContent,
  ).toContain('the save profiles already restored are put back')
  fireEvent.click(screen.getByRole('button', { name: 'Restore now' }))
  const notice = await screen.findByText(
    /Alpha \(Profile B\) could not be restored/,
  )
  expect(notice.textContent).toContain(
    'The save profiles already restored were put back as they were.',
  )
  expect(notice.textContent).not.toContain('games')
})

it('shows why a restore had nothing to do', async () => {
  show(null)
  vi.spyOn(ipc, 'restoreAtPreview').mockRejectedValue(
    'save_restore_nothing_to_change',
  )
  pickDate()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  expect(
    await screen.findByText(/Nothing to restore: every game is already/),
  ).toBeTruthy()
})

it('reviews the newest copy of every game without a date, and goes back to the source', async () => {
  show(null)
  const local = vi.spyOn(ipc, 'restoreAtPreview').mockResolvedValue(preview)
  expect(screen.queryByLabelText('Date and time')).toBeNull()
  const before = Date.now()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  await screen.findByRole('list', { name: 'Restore preview' })
  expect(local.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(before)
  expect(
    screen.getByRole('listitem', { current: 'step' }).textContent,
  ).toContain('2 · Review')
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  await waitFor(() =>
    expect(screen.queryByRole('list', { name: 'Restore preview' })).toBeNull(),
  )
})

it('on Cloud, restores every game from its newest Cloud save without a date; dated Cloud history stays Plus', async () => {
  show('cloud')
  const cloud = vi
    .spyOn(cloudIpc, 'restoreAtPreview')
    .mockResolvedValue({ items: preview, notOnThisPc: 0 })
  const newest = await screen.findByRole('radio', {
    name: /^Cloud · newest saves/,
  })
  await waitFor(() => expect((newest as HTMLInputElement).disabled).toBe(false))
  expect(
    (
      screen.getByRole('radio', {
        name: /^Cloud · as of a date/,
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true)
  fireEvent.click(newest)
  expect(screen.queryByLabelText('Date and time')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  await screen.findByRole('list', { name: 'Restore preview' })
  expect(cloud).toHaveBeenCalledWith(expect.any(Number), true)
})
