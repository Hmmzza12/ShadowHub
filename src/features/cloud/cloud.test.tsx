import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { AccountPage, CloudSettings, CloudTestService } from './cloud-settings'
import { CloudSaves } from './cloud-saves'
import {
  cloudIpc as ipc,
  REAUTHENTICATED_EVENT,
  SENSITIVE_SIGN_IN_ID,
  type CloudStatus,
  type CloudView,
} from '@/lib/cloud-ipc'
import { saveIpc, type SaveView } from '@/lib/save-ipc'
import { billingIpc } from '@/lib/billing-ipc'
import { authIpc } from '@/lib/auth-ipc'
// 32 synthetic bytes in the service's form (G8 shows them as 16 blocks).
const SYNTHETIC_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const disconnected: CloudView = {
  account: null,
  bindings: [],
  busy: false,
  productionReady: false,
  localHeads: {},
}
const connected: CloudView = {
  ...disconnected,
  account: {
    accountId: 'account',
    deviceId: 'device',
    endpoint: 'http://127.0.0.1:8787',
    recoveryConfirmed: false,
  },
}
const local: SaveView = {
  profiles: [],
  jobs: [],
  settings: { autoBackup: true, keepLatest: 10, dailyDays: 30, capBytes: null },
  totalBytes: 0,
  busy: false,
  gameTitles: {},
}
afterEach(() => vi.restoreAllMocks())
function show(
  view = disconnected,
  game = false,
  saves = local,
  account: Partial<CloudStatus> = {},
  page: 'cloud' | 'account' | 'test-service' = 'cloud',
) {
  vi.spyOn(authIpc, 'state').mockResolvedValue({
    status: 'signed_out',
    error: null,
    email: null,
    methods: [],
    factors: [],
    recovery: false,
  })
  vi.spyOn(billingIpc, 'status').mockResolvedValue({
    configured: false,
    environment: null,
    plan: 'free',
    status: 'unconfigured',
  })
  vi.spyOn(ipc, 'view').mockResolvedValue(view)
  vi.spyOn(ipc, 'status').mockResolvedValue({
    access_state: 'active',
    status: 'active',
    entitlement: 'active',
    period_end: 9999999999999,
    grace_days: 30,
    used_bytes: 0,
    quota_bytes: 1048576,
    keep_versions: 30,
    ...account,
  })
  vi.spyOn(ipc, 'devices').mockResolvedValue([
    {
      id: 'other',
      name: 'Other PC',
      platform: 'windows',
      created_at: 1,
      last_seen: 2,
      revoked: 0,
    },
  ])
  vi.spyOn(ipc, 'profiles').mockResolvedValue([])
  vi.spyOn(saveIpc, 'view').mockResolvedValue(saves)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  // The settings pages link to each other, so they render inside a router.
  const router = createRouter({
    routeTree: createRootRoute({
      component: () =>
        page === 'account' ? (
          <AccountPage />
        ) : page === 'test-service' ? (
          <CloudTestService />
        ) : (
          <CloudSettings />
        ),
    }),
    history: createMemoryHistory(),
  })
  render(
    <QueryClientProvider client={client}>
      {game ? <CloudSaves gameId="game" /> : <RouterProvider router={router} />}
    </QueryClientProvider>,
  )
  return client
}
it('does not request network account status for a disconnected free local user', async () => {
  show()
  expect(
    await screen.findByText(/Everything local stays free forever/),
  ).toBeInTheDocument()
  expect(ipc.status).not.toHaveBeenCalled()
  expect(screen.queryByText('Connect to local test service')).toBeNull()
})
it('keeps the local test service, with nothing sent before consent (Developer options)', async () => {
  show(disconnected, false, local, {}, 'test-service')
  await screen.findByText('Connect to local test service')
  expect(
    screen.getByRole('button', {
      name: 'Sign in to test service',
      hidden: true,
    }),
  ).toBeDisabled()
})
it('requires synthetic-data consent before fixture sign-in', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue()
  show(disconnected, false, local, {}, 'test-service')
  fireEvent.click(await screen.findByText('Connect to local test service'))
  const button = screen.getByRole('button', { name: 'Sign in to test service' })
  expect(button).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/I will use synthetic saves only/))
  fireEvent.click(button)
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sign_in', confirmed: true }),
    ),
  )
})
it('recovery confirmation is gated and the displayed secret is cleared afterwards', async () => {
  vi.spyOn(ipc, 'setupRecovery').mockResolvedValue(SYNTHETIC_KEY)
  const action = vi.spyOn(ipc, 'action').mockResolvedValue()
  const client = show(connected)
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Create or resume recovery setup',
    }),
  )
  // G8: the same 32 bytes as 24 numbered words; Save as a file… goes through Windows' dialog.
  const grid = await screen.findByRole('list', { name: 'Private recovery key' })
  const blocks = within(grid).getAllByRole('listitem')
  expect(blocks).toHaveLength(24)
  expect(blocks[0]).toHaveTextContent('1abandon')
  const file = vi.spyOn(ipc, 'saveKeyFile').mockResolvedValue(true)
  fireEvent.click(screen.getByRole('button', { name: 'Save as a file…' }))
  await waitFor(() =>
    expect(file).toHaveBeenCalledWith(expect.arrayContaining(['abandon'])),
  )
  expect(await screen.findByText(/^Saved\. Keep the file/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  fireEvent.click(screen.getByLabelText('I’ve written it down'))
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      type: 'confirm_recovery',
      saved: true,
    }),
  )
  await waitFor(() =>
    expect(
      screen.queryByRole('list', { name: 'Private recovery key' }),
    ).not.toBeInTheDocument(),
  )
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain(SYNTHETIC_KEY)
})
it('device revocation requires a second explicit confirmation and cancel does not dispatch', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue()
  show(connected)
  fireEvent.click(await screen.findByRole('button', { name: 'Remove…' }))
  expect(action).not.toHaveBeenCalled()
  expect(
    screen.getByRole('alertdialog', { name: 'Confirm Cloud action' }),
  ).toHaveTextContent('Its saves stay in Cloud')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(action).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove PC' }))
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      type: 'revoke_device',
      device: 'other',
      confirmed: true,
    }),
  )
})
it('Cloud account deletion explains local preservation and does not run on the first click', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue()
  show(connected, false, local, {}, 'account')
  const button = await screen.findByRole('button', { name: 'Delete account…' })
  expect(button).toBeDisabled()
  fireEvent.click(screen.getByRole('switch', { name: /can’t be recovered/ }))
  fireEvent.click(button)
  expect(action).not.toHaveBeenCalled()
  expect(
    screen.getByText(/Permanently delete this Cloud account/),
  ).toHaveTextContent('Local saves and snapshots remain intact')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(action).not.toHaveBeenCalled()
})
it('game details explain that Cloud is optional without a purchase dialog', async () => {
  show(disconnected, true)
  expect(
    await screen.findByText(/Cloud backup is not enabled/),
  ).toBeInTheDocument()
  expect(
    screen.getByText(/Local backup is free and needs no account/),
  ).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('requires confirmation with reviewed heads before a cloud restore and supports older history', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue()
  const history = vi.spyOn(ipc, 'history').mockResolvedValue({
    head: 'remote-head',
    next: 'older-cursor',
    snapshots: [],
    head_snapshot: {
      id: 'remote-head',
      device_id: 'other-device',
      parent_id: null,
      manifest_object: 'object',
      content_id: 'hash',
      captured_at: 1000,
      created_at: 1000,
      preserved: 0,
      state: 'ready',
    },
  })
  vi.spyOn(ipc, 'inspect').mockResolvedValue({
    roots: ['remote-root'],
    manifest: {
      id: 'remote-head',
      profileId: 'remote-profile',
      createdAt: 1000,
      files: [
        { rootId: 'remote-root', path: 'slot.sav', size: 12, hash: 'hash' },
      ],
    },
  })
  show(
    {
      ...connected,
      account: { ...connected.account!, recoveryConfirmed: true },
      localHeads: { profile: 'local-head' },
      bindings: [
        {
          profileId: 'profile',
          remoteProfileId: 'remote-profile',
          rootMapJson: '{}',
          enabled: false,
          baselineLocalId: null,
          baselineRemoteId: null,
          remoteHead: 'remote-head',
          lastSync: null,
          state: 'conflict',
          errorCode: null,
        },
      ],
    },
    true,
    {
      ...local,
      profiles: [
        {
          profile: {
            id: 'profile',
            gameId: 'game',
            gameSourceId: null,
            name: 'Synthetic saves',
            active: true,
            autoBackup: true,
            createdAt: 1,
          },
          roots: [],
          bytes: 10,
          history: [
            {
              id: 'local-head',
              profileId: 'profile',
              createdAt: 1,
              reason: 'manual',
              parentId: null,
              totalBytes: 10,
              changedFiles: 1,
              pinned: false,
              state: 'available',
              contentHash: 'local-hash',
            },
          ],
        },
      ],
    },
  )
  fireEvent.click(
    await screen.findByRole('button', { name: 'Choose version…' }),
  )
  expect(
    await screen.findByText(/Cloud file summary: 1 files/),
  ).toHaveTextContent('12 bytes')
  fireEvent.click(screen.getByRole('button', { name: 'Use cloud version' }))
  expect(action).not.toHaveBeenCalled()
  expect(screen.getByText(/Import and restore the reviewed/)).toHaveTextContent(
    'Close the game first',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Confirm save action' }))
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      type: 'enqueue',
      profile: 'profile',
      action: 'use_cloud',
      confirmed: true,
      review_local: 'local-head',
      review_remote: 'remote-head',
    }),
  )
  expect(action.mock.calls[0]?.[0]).toEqual({
    type: 'discard',
    profile: 'profile',
    confirmed: true,
  })
  fireEvent.click(screen.getByRole('button', { name: 'Load older history' }))
  await waitFor(() =>
    expect(history).toHaveBeenCalledWith('profile', 'older-cursor'),
  )
})
it('shows plan limits, pauses uploads above them and trims protected history only after confirmation', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue()
  show(connected, false, local, {
    level: 'cloud',
    tier: 'cloud',
    used_bytes: 2097152,
    quota_bytes: 1048576,
    device_limit: 2,
    devices_in_use: 3,
    history_days: 30,
    history_protect_before: 1000,
  })
  const summary = await screen.findByRole('group', { name: 'Cloud summary' })
  await waitFor(() => expect(summary).toHaveTextContent('of 2 PCs'))
  expect(summary).toHaveTextContent('30-day history')
  expect(
    screen.getByText(/Uploads are paused/).closest('[role="status"]'),
  ).toHaveTextContent('Nothing was deleted')
  expect(screen.queryByText(/Cloud versions per profile/)).toBeNull()
  fireEvent.click(
    screen.getByRole('button', { name: 'Trim Cloud history to my plan' }),
  )
  expect(action).not.toHaveBeenCalled()
  expect(
    screen.getByText(/older than your plan's 30-day history/),
  ).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Trim history' }))
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      type: 'trim_history',
      confirmed: true,
    }),
  )
})
it('a free account sees no PC or history limits and no trim action', async () => {
  show(connected, false, local, { level: 'free_account' })
  const summary = await screen.findByRole('group', { name: 'Cloud summary' })
  await waitFor(() => expect(summary).toHaveTextContent('Free account'))
  expect(screen.queryByText(/PCs syncing/)).toBeNull()
  expect(
    screen.queryByRole('button', { name: 'Trim Cloud history to my plan' }),
  ).toBeNull()
})
it('a plan an administrator granted is named as granted, with the date it ends', async () => {
  show(connected, false, local, {
    level: 'plus',
    tier: 'plus',
    granted: true,
    grant_ends_at: Date.UTC(2027, 5, 1, 12),
    device_limit: 5,
    devices_in_use: 1,
    history_days: 365,
  })
  const summary = await screen.findByRole('group', { name: 'Cloud summary' })
  await waitFor(() =>
    expect(summary).toHaveTextContent(/Until .*Plans & billing/),
  )
  expect(screen.getByText('Plus (granted)')).toBeInTheDocument()
})

const reauth = 'identity_reauthentication_required'
const signedInAgain = () =>
  act(() => {
    window.dispatchEvent(new Event(REAUTHENTICATED_EVENT))
  })
it('a recovery step refused for an old sign-in explains it in place and finishes after signing in again', async () => {
  const setup = vi
    .spyOn(ipc, 'setupRecovery')
    .mockRejectedValueOnce(reauth)
    .mockResolvedValue(SYNTHETIC_KEY)
  show(connected)
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Create or resume recovery setup',
    }),
  )
  expect(
    await screen.findByText(/For your security, sign in again to finish\./),
  ).toHaveTextContent('This finishes on its own after you sign in.')
  // Shown next to the action, not as the generic message at the bottom.
  expect(screen.queryByText(/Sign in again in Account before/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
  expect(
    (document.getElementById(SENSITIVE_SIGN_IN_ID) as HTMLDetailsElement).open,
  ).toBe(true)
  await signedInAgain()
  await waitFor(() => expect(setup).toHaveBeenCalledTimes(2))
  expect(
    await screen.findByRole('list', { name: 'Private recovery key' }),
  ).toBeInTheDocument()
  expect(screen.queryByText(/For your security/)).toBeNull()
  // Confirming later than 5 minutes: the same key stays on screen until it works.
  const confirmAction = vi
    .spyOn(ipc, 'action')
    .mockRejectedValueOnce(reauth)
    .mockResolvedValue()
  fireEvent.click(
    screen.getByRole('checkbox', {
      name: 'I’ve written it down',
    }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(
    await screen.findByText(/Your key stays the same\./),
  ).toBeInTheDocument()
  expect(
    screen.getByRole('list', { name: 'Private recovery key' }),
  ).toHaveTextContent('1abandon')
  await signedInAgain()
  await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(2))
  expect(confirmAction).toHaveBeenLastCalledWith({
    type: 'confirm_recovery',
    saved: true,
  })
  expect(setup).toHaveBeenCalledTimes(2)
})
it('unlock names a word that does not look right and sends nothing (G8)', async () => {
  const unlock = vi.spyOn(ipc, 'unlock').mockResolvedValue()
  show(connected)
  const words = Array.from({ length: 24 }, () => 'abandon')
  words[6] = 'qqqq'
  fireEvent.change(await screen.findByLabelText('Existing recovery key'), {
    target: { value: words.join(' ') },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock on this PC' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Word 7 doesn’t look right.',
  )
  expect(unlock).not.toHaveBeenCalled()
})
it('unlock accepts the key as typed blocks (G8)', async () => {
  const unlock = vi.spyOn(ipc, 'unlock').mockResolvedValue()
  show(connected)
  fireEvent.change(await screen.findByLabelText('Existing recovery key'), {
    target: {
      value:
        '0001-0203 0405-0607-0809-0a0b-0c0d-0e0f-1011-1213-1415-1617-1819-1a1b-1c1d-1e1f',
    },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock on this PC' }))
  await waitFor(() => expect(unlock).toHaveBeenCalledWith(SYNTHETIC_KEY))
})
it('a refused unlock never reuses the typed recovery key', async () => {
  const unlock = vi.spyOn(ipc, 'unlock').mockRejectedValue(reauth)
  show(connected)
  fireEvent.change(await screen.findByLabelText('Existing recovery key'), {
    target: { value: SYNTHETIC_KEY },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock on this PC' }))
  expect(
    await screen.findByText(/Then enter your recovery key again\./),
  ).toBeInTheDocument()
  expect(screen.getByLabelText('Existing recovery key')).toHaveValue('')
  await signedInAgain()
  expect(unlock).toHaveBeenCalledTimes(1)
})
it('a confirmed device revoke refused for an old sign-in finishes once after signing in again', async () => {
  const action = vi
    .spyOn(ipc, 'action')
    .mockRejectedValueOnce(reauth)
    .mockResolvedValue()
  show({
    ...connected,
    account: { ...connected.account!, recoveryConfirmed: true },
  })
  vi.spyOn(saveIpc, 'view').mockResolvedValue(local)
  fireEvent.click(await screen.findByRole('button', { name: 'Remove…' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove PC' }))
  expect(
    await screen.findByText(/For your security, sign in again to finish\./),
  ).toBeInTheDocument()
  await signedInAgain()
  await waitFor(() => expect(action).toHaveBeenCalledTimes(2))
  expect(action).toHaveBeenLastCalledWith({
    type: 'revoke_device',
    device: 'other',
    confirmed: true,
  })
  await signedInAgain()
  expect(action).toHaveBeenCalledTimes(2)
})
