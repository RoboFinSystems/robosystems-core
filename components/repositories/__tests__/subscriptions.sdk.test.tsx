// A failed subscription read against the real @robosystems/client must not
// render as "no subscriptions".
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { json, stubFetch, type FetchStub } from '../../../test/sdk-fetch'

vi.mock('../../../contexts/org-context', () => ({
  useOrg: () => ({ currentOrg: { id: 'org_1' } }),
}))
vi.mock('../../../contexts/service-offerings-context', () => ({
  useServiceOfferings: () => ({
    offerings: {
      repositoryPlans: {
        sec: {
          enabled: true,
          trialDays: 14,
          name: 'SEC',
          description: 'SEC filings',
          plans: [
            {
              plan: 'sec-starter',
              name: 'Starter',
              monthlyPrice: 10,
              monthlyCredits: 100,
            },
            {
              plan: 'sec-advanced',
              name: 'Advanced',
              monthlyPrice: 30,
              monthlyCredits: 300,
            },
          ],
        },
      },
    },
    isLoading: false,
  }),
}))
vi.mock('../../../hooks/use-user', () => ({
  useUser: () => ({ user: { id: 'user_owner' } }),
}))
vi.mock('../../../contexts/graph-context', () => ({
  useGraphContext: () => ({
    setCurrentGraph: vi.fn(),
    refreshGraphs: vi.fn(),
  }),
}))

import { ActiveSubscriptions } from '../ActiveSubscriptions'
import { BrowseRepositories } from '../BrowseRepositories'

let net: FetchStub
beforeEach(() => {
  net = stubFetch(() => json(503, { detail: 'Service Unavailable' }))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('subscription list failures', () => {
  it('ActiveSubscriptions shows the error, not the empty state', async () => {
    render(<ActiveSubscriptions emptyState={<p>No subscriptions yet</p>} />)
    await waitFor(() =>
      expect(
        screen.getAllByText(/Failed to load subscriptions/).length
      ).toBeGreaterThan(0)
    )
    expect(screen.queryByText('No subscriptions yet')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Try again' })
    ).toBeInTheDocument()
    expect(net.requests('GET', '/subscriptions').length).toBeGreaterThan(0)
  })

  it('BrowseRepositories offers no Subscribe while it cannot tell what the org holds', async () => {
    render(<BrowseRepositories />)
    await waitFor(() =>
      expect(
        screen.getAllByText(/Failed to load subscriptions/).length
      ).toBeGreaterThan(0)
    )
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull()
  })
})

describe("an owner whose org's only seat is a member's", () => {
  // The API lists every member's row to an owner or admin.
  const membersSeat = () =>
    stubFetch((r) =>
      r.url.includes('/v1/billing/subscriptions/org_1')
        ? json(200, [
            {
              id: 'sub_m',
              resource_type: 'repository',
              resource_id: 'sec',
              user_id: 'user_member',
              plan_name: 'sec-starter',
              plan_display_name: 'Starter',
              billing_interval: 'monthly',
              status: 'active',
              base_price_cents: 1000,
            },
          ])
        : json(200, {})
    )

  it('BrowseRepositories still offers the owner a seat of their own', async () => {
    membersSeat()
    render(<BrowseRepositories />)
    expect(
      await screen.findAllByRole('button', { name: /Subscribe/ })
    ).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /Current Plan/ })).toBeNull()
  })

  it("ActiveSubscriptions does not list the member's seat as the owner's", async () => {
    membersSeat()
    render(<ActiveSubscriptions emptyState={<p>No subscriptions yet</p>} />)
    expect(await screen.findByText('No subscriptions yet')).toBeInTheDocument()
  })
})

describe('a repository that opens with a free trial', () => {
  const listing = (rows: object[]) =>
    stubFetch((r) =>
      r.url.includes('/v1/billing/subscriptions/org_1')
        ? json(200, rows)
        : json(200, {})
    )
  const seat = (overrides: object) => ({
    id: 'sub_1',
    resource_type: 'repository',
    resource_id: 'sec',
    user_id: 'user_owner',
    plan_name: 'sec-starter',
    plan_display_name: 'Starter',
    billing_interval: 'monthly',
    status: 'active',
    base_price_cents: 1000,
    ...overrides,
  })

  it('offers the trial to an org that has never subscribed', async () => {
    listing([])
    render(<BrowseRepositories />)
    expect(
      await screen.findByRole('button', { name: 'Start Starter free trial' })
    ).toBeInTheDocument()
    expect(screen.getByText(/14-day free trial on either/)).toBeInTheDocument()
  })

  it('keeps a refused trial on the page, with the way to verify', async () => {
    stubFetch((r) =>
      r.url.includes('/v1/billing/checkout')
        ? json(403, {
            detail:
              'Verify your email to start the free trial: use the link we sent to a@b.co, or send a new one from Settings at https://robosystems.ai/settings',
          })
        : r.url.includes('/v1/billing/subscriptions/org_1')
          ? json(200, [])
          : json(200, {})
    )
    render(<BrowseRepositories />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Start Starter free trial' })
    )

    const notice = await screen.findByTestId('subscribe-error')
    expect(notice).toHaveTextContent(
      /Verify your email to start the free trial/
    )
    expect(
      screen.getByRole('link', { name: 'Send a new verification email' })
    ).toHaveAttribute('href', '/settings')
  })

  it('offers the paid plan once anyone in the org has had a seat', async () => {
    listing([seat({ user_id: 'user_member', status: 'canceled' })])
    render(<BrowseRepositories />)
    expect(
      await screen.findByRole('button', { name: 'Subscribe to Starter' })
    ).toBeInTheDocument()
    expect(screen.queryByText(/free trial/)).toBeNull()
  })

  it('marks a running trial on both screens', async () => {
    const trialEnd = new Date(Date.now() + 5 * 86_400_000).toISOString()
    listing([seat({ trial_ends_at: trialEnd, current_period_end: trialEnd })])
    const { unmount } = render(<BrowseRepositories />)
    expect(await screen.findByText(/Free trial -/)).toBeInTheDocument()
    unmount()

    render(<ActiveSubscriptions />)
    expect(await screen.findByText(/Free trial, ends/)).toBeInTheDocument()
  })

  it('drops a trial that ended at once, though its period runs on', async () => {
    const trialEnd = new Date(Date.now() + 5 * 86_400_000).toISOString()
    listing([
      seat({
        status: 'canceled',
        trial_ends_at: trialEnd,
        current_period_end: trialEnd,
        ends_at: new Date(Date.now() - 60_000).toISOString(),
      }),
    ])
    render(<ActiveSubscriptions emptyState={<p>No subscriptions yet</p>} />)
    expect(await screen.findByText('No subscriptions yet')).toBeInTheDocument()
  })

  it('offers Subscribe again once a seat has ended, west of UTC too', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Chicago'
    try {
      // As the API writes it: UTC with no zone.
      const ended = new Date(Date.now() - 30 * 60_000)
        .toISOString()
        .replace('Z', '')
      listing([seat({ status: 'canceled', ends_at: ended })])
      render(<BrowseRepositories />)
      expect(
        await screen.findByRole('button', { name: 'Subscribe to Starter' })
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Current Plan/ })).toBeNull()
    } finally {
      process.env.TZ = zone
    }
  })

  it('puts a banner under the page header, not above it', async () => {
    listing([seat({})])
    render(<ActiveSubscriptions banner={<p>Trial notice</p>} />)
    const heading = await screen.findByRole('heading', {
      name: 'Repository Subscriptions',
    })
    const banner = screen.getByText('Trial notice')
    expect(
      heading.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('says a plan change inside the trial charges nothing today', async () => {
    const trialEnd = new Date(Date.now() + 5 * 86_400_000).toISOString()
    listing([seat({ trial_ends_at: trialEnd, current_period_end: trialEnd })])
    render(<BrowseRepositories />)

    fireEvent.click(
      await screen.findByRole('button', { name: /Upgrade to Advanced/ })
    )

    expect(
      await screen.findByText(/Nothing is charged today/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/prorated/)).toBeNull()
  })

  it('keeps the proration notice for a paid seat', async () => {
    listing([seat({})])
    render(<BrowseRepositories />)

    fireEvent.click(
      await screen.findByRole('button', { name: /Upgrade to Advanced/ })
    )

    expect(await screen.findByText(/prorated amount/)).toBeInTheDocument()
  })
})

describe('a seat that is held but not in good standing', () => {
  const inDays = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().replace('Z', '')
  const seat = (overrides: object) => ({
    id: 'sub_1',
    resource_type: 'repository',
    resource_id: 'sec',
    user_id: 'user_owner',
    plan_name: 'sec-starter',
    plan_display_name: 'Starter',
    billing_interval: 'monthly',
    status: 'active',
    base_price_cents: 1000,
    ...overrides,
  })
  const listing = (...rows: object[]) =>
    stubFetch((r) =>
      r.url.includes('/v1/billing/subscriptions/org_1')
        ? json(200, rows)
        : json(200, {})
    )
  const renderActive = () => {
    const actions = { onCancel: vi.fn(), onKeep: vi.fn() }
    render(
      <ActiveSubscriptions
        {...actions}
        onBrowse={vi.fn()}
        onOpenConsole={vi.fn()}
        emptyState={<p>No subscriptions yet</p>}
      />
    )
    return actions
  }
  const button = (name: string | RegExp) =>
    screen.queryByRole('button', { name })

  it.each([
    ['past_due', 'Payment failed', true],
    ['unpaid', 'Suspended', false],
  ])(
    'keeps a %s seat on both screens, and does not offer it for sale',
    async (status, label, hasAccess) => {
      listing(seat({ status }))
      const { onCancel } = renderActive()
      expect(await screen.findByText(label)).toBeInTheDocument()
      expect(screen.getByText(/can update the card/)).toBeInTheDocument()
      expect(button('Change Plan')).toBeNull()
      expect(button('Console') !== null).toBe(hasAccess)
      fireEvent.click(button('Cancel Subscription')!)
      expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ status }))
      cleanup()

      render(<BrowseRepositories onViewSubscriptions={vi.fn()} />)
      expect(
        await screen.findByText(new RegExp(`^${label}`))
      ).toBeInTheDocument()
      expect(button(/Subscribe/)).toBeNull()
      expect(button('Upgrade to Advanced')).toBeDisabled()
      expect(button('View My Subscriptions')).toBeInTheDocument()
    }
  )

  it('says when a cancelled seat ends, and offers to keep it', async () => {
    listing(seat({ status: 'canceled', ends_at: inDays(20) }))
    const { onKeep } = renderActive()
    expect(await screen.findByText(/^Cancelled, ends/)).toBeInTheDocument()
    expect(screen.queryByText('Active')).toBeNull()
    expect(button('Cancel Subscription')).toBeNull()
    expect(button('Change Plan')).toBeNull()
    fireEvent.click(button('Keep Subscription')!)
    expect(onKeep).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sub_1' })
    )
    cleanup()

    render(<BrowseRepositories />)
    expect(await screen.findByText(/^Cancelled, ends/)).toBeInTheDocument()
    expect(button('Upgrade to Advanced')).toBeDisabled()
  })

  it('shows the new seat when one was bought while the old runs out', async () => {
    listing(
      seat({ id: 'old', status: 'canceled', ends_at: inDays(5) }),
      seat({ id: 'new', status: 'active' })
    )
    renderActive()
    expect(await screen.findByText('Active')).toBeInTheDocument()
    expect(screen.queryByText(/^Cancelled/)).toBeNull()
  })

  it('offers no action the API refuses during a plan change', async () => {
    listing(seat({ status: 'upgrading' }))
    renderActive()
    expect(await screen.findByText('Changing plan')).toBeInTheDocument()
    expect(button('Cancel Subscription')).toBeNull()
    expect(button('Change Plan')).toBeNull()
  })

  it('leaves an active seat its actions', async () => {
    listing(seat({}))
    renderActive()
    expect(await screen.findByText('Active')).toBeInTheDocument()
    expect(button('Cancel Subscription')).toBeInTheDocument()
    expect(button('Change Plan')).toBeInTheDocument()
    expect(button('Keep Subscription')).toBeNull()
  })

  it('does not tell a paused seat that a payment failed', async () => {
    listing(seat({ status: 'paused' }))
    renderActive()
    expect(await screen.findByText('Paused')).toBeInTheDocument()
    expect(screen.getByText(/Contact support/)).toBeInTheDocument()
    expect(screen.queryByText(/is paid|payment/i)).toBeNull()
    cleanup()

    render(<BrowseRepositories />)
    expect(await screen.findByText(/^Paused/)).toBeInTheDocument()
    expect(screen.queryByText(/payment failed/i)).toBeNull()
    expect(button(/Subscribe/)).toBeNull()
  })

  it('does not show a declined checkout as a seat', async () => {
    listing(seat({ status: 'unpaid', resource_id: '' }))
    renderActive()
    expect(await screen.findByText('No subscriptions yet')).toBeInTheDocument()
  })

  it.each([
    ['provisioning', ''],
    ['provisioning', 'sec'],
    ['pending', 'sec'],
  ])(
    'does not sell a second seat while a %s one is set up (repository "%s")',
    async (status, resource_id) => {
      listing(seat({ status, resource_id }))
      render(<BrowseRepositories />)
      expect(await screen.findByText(/being set up/)).toBeInTheDocument()
      screen
        .queryAllByRole('button', { name: /Subscribe|trial|Upgrade/ })
        .forEach((offer) => expect(offer).toBeDisabled())
    }
  )
})
