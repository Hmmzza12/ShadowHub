import { createMemoryHistory } from '@tanstack/react-router'
import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { authIpc } from '@/lib/auth-ipc'
import { billingIpc } from '@/lib/billing-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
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
  vi.spyOn(authIpc, 'state').mockResolvedValue({
    status: 'signed_out',
    error: null,
    email: null,
    methods: [],
    factors: [],
    recovery: false,
  })
  return {
    plans: vi.spyOn(billingIpc, 'plans'),
    status: vi.spyOn(billingIpc, 'status'),
    action: vi.spyOn(billingIpc, 'action'),
    view: vi.spyOn(cloudIpc, 'view'),
  }
}

afterEach(() => {
  Object.assign(globalThis, { __BETA__: false, __TEST_SERVICE__: true })
  vi.restoreAllMocks()
})

describe('the friends’ beta has no Cloud', () => {
  beforeEach(() => Object.assign(globalThis, { __BETA__: true }))

  it.each([
    ['cloud', 'Cloud & devices'],
    ['plans', 'Plans & billing'],
    ['account', 'Account & security'],
  ])(
    '%s says Cloud arrives after the beta and calls nothing',
    async (page, label) => {
      const spies = configure()
      render(
        <App
          history={createMemoryHistory({
            initialEntries: [`/settings?page=${page}`],
          })}
        />,
      )
      await screen.findByRole('heading', { level: 1, name: label })
      const notice = await screen.findByRole('heading', {
        level: 2,
        name: 'Cloud arrives after the beta',
      })
      expect(notice).toBeVisible()
      expect(screen.getByText(/stays free/)).toBeVisible()
      // Nothing sign-in, plan or payment shaped is on the page.
      const main = screen.getByRole('main')
      expect(
        within(main).queryByRole('button', { name: /sign in/i }),
      ).toBeNull()
      expect(within(main).queryByText(/TEST PAYMENTS/)).toBeNull()
      if (page !== 'plans')
        expect(within(main).queryByText(/Cloud Plus|per month/)).toBeNull()
      expect(spies.plans).not.toHaveBeenCalled()
      expect(spies.status).not.toHaveBeenCalled()
      expect(spies.action).not.toHaveBeenCalled()
    },
  )

  it('shows the three plans on Plans & billing, Cloud marked after the beta, with nothing to buy', async () => {
    const spies = configure()
    render(
      <App
        history={createMemoryHistory({
          initialEntries: ['/settings?page=plans'],
        })}
      />,
    )
    const plans = await screen.findByRole('list', { name: 'Plans' })
    const cards = within(plans).getAllByRole('listitem', { name: '' })
    expect(cards.length).toBeGreaterThanOrEqual(3)
    expect(within(plans).getByText('Current plan')).toBeVisible()
    const soon = within(plans).getAllByRole('button', {
      name: 'Coming after the beta',
    })
    expect(soon).toHaveLength(2)
    for (const button of soon)
      expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(
      within(plans).queryByRole('button', { name: /subscribe/i }),
    ).toBeNull()
    expect(spies.plans).not.toHaveBeenCalled()
    expect(spies.action).not.toHaveBeenCalled()
  })

  it('never shows a price on the plan cards: every card says Price at launch (prices come only from Paddle)', async () => {
    configure()
    render(
      <App
        history={createMemoryHistory({
          initialEntries: ['/settings?page=plans'],
        })}
      />,
    )
    const plans = await screen.findByRole('list', { name: 'Plans' })
    expect(within(plans).getAllByText('Price at launch')).toHaveLength(3)
    // No currency sign, no amount, no "monthly" or "a year" anywhere on the cards.
    expect(plans.textContent).not.toMatch(
      /[€$£¥]|\d+\s*[.,]\s*\d{2}|\bEUR\b|\bUSD\b|monthly|a year|per month|per year|forever/i,
    )
  })

  it('says BETA beside the brand in the title bar', async () => {
    configure()
    render(
      <App
        history={createMemoryHistory({
          initialEntries: ['/settings?page=about'],
        })}
      />,
    )
    expect(await screen.findByText('BETA')).toBeVisible()
  })
})

describe('the local test service is a development and test-build tool', () => {
  it('is in Developer options when the build has it, and never on the Cloud page', async () => {
    Object.assign(globalThis, { __TEST_SERVICE__: true })
    configure()
    vi.spyOn(uiIpc, 'developerOptions').mockResolvedValue(true)
    vi.spyOn(cloudIpc, 'view').mockResolvedValue({
      account: null,
      bindings: [],
      localHeads: {},
      busy: false,
      productionReady: false,
    } as never)
    const cloud = render(
      <App
        history={createMemoryHistory({
          initialEntries: ['/settings?page=cloud'],
        })}
      />,
    )
    expect(await screen.findByText('Cloud is off on this PC')).toBeVisible()
    expect(screen.queryByText('Connect to local test service')).toBeNull()
    cloud.unmount()
    render(
      <App
        history={createMemoryHistory({
          initialEntries: ['/settings?page=system'],
        })}
      />,
    )
    expect(
      await screen.findByText('Connect to local test service'),
    ).toBeVisible()
  })

  it('leaves it out of builds meant for people', async () => {
    Object.assign(globalThis, { __TEST_SERVICE__: false })
    configure()
    vi.spyOn(cloudIpc, 'view').mockResolvedValue({
      account: null,
      bindings: [],
      localHeads: {},
      busy: false,
      productionReady: false,
    } as never)
    render(
      <App
        history={createMemoryHistory({
          initialEntries: ['/settings?page=cloud'],
        })}
      />,
    )
    await screen.findByRole('heading', { level: 1, name: 'Cloud & devices' })
    expect(await screen.findByText('Cloud is off on this PC')).toBeVisible()
    expect(screen.queryByText('Connect to local test service')).toBeNull()
    expect(screen.queryByText(/local test connection/)).toBeNull()
  })
})
