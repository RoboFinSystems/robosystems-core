import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LandingFooterProps } from '../LandingFooter'

// The Company column resolves Research and Blog against which app is running, so each
// case loads the footer fresh with CURRENT_APP mocked to that app.
const APPS: Record<string, { displayName: string; url: string }> = {
  robosystems: { displayName: 'RoboSystems', url: 'https://robosystems.ai' },
  roboledger: { displayName: 'RoboLedger', url: 'https://roboledger.ai' },
  roboinvestor: { displayName: 'RoboInvestor', url: 'https://roboinvestor.ai' },
}

async function renderAs(app: string, props: Partial<LandingFooterProps> = {}) {
  vi.resetModules()
  vi.doMock('../../../auth-core/config', () => ({
    CURRENT_APP: app,
    getAppConfig: (name: string) => APPS[name],
  }))
  const { LandingFooter } = await import('../LandingFooter')
  return render(
    <LandingFooter tagline="Tagline" productLinks={[]} {...props} />
  )
}

const link = (name: string) => screen.getByRole('link', { name })

describe('LandingFooter company links', () => {
  afterEach(() => {
    vi.doUnmock('../../../auth-core/config')
  })

  it('sends Research to roboinvestor.ai from another app, in a new tab', async () => {
    await renderAs('roboledger')
    expect(link('Research')).toHaveAttribute(
      'href',
      'https://roboinvestor.ai/research'
    )
    expect(link('Research')).toHaveAttribute('target', '_blank')
  })

  it('keeps Research on the same site inside roboinvestor', async () => {
    await renderAs('roboinvestor')
    expect(link('Research')).toHaveAttribute('href', '/research')
    expect(link('Research')).not.toHaveAttribute('target')
  })

  it('defaults Blog to the platform blog from another app', async () => {
    await renderAs('roboledger')
    expect(link('Blog')).toHaveAttribute('href', 'https://robosystems.ai/blog')
    expect(link('Blog')).toHaveAttribute('target', '_blank')
  })

  it('sends Blog to the app’s own lane when one is passed', async () => {
    await renderAs('roboledger', { blogHref: '/blog' })
    expect(link('Blog')).toHaveAttribute('href', '/blog')
    expect(link('Blog')).not.toHaveAttribute('target')
  })

  it('serves the platform blog itself on robosystems', async () => {
    await renderAs('robosystems')
    expect(link('Blog')).toHaveAttribute('href', '/blog')
    expect(link('Blog')).not.toHaveAttribute('target')
  })

  it('sends About to robosystems.ai from another app, in a new tab', async () => {
    await renderAs('roboledger')
    expect(link('About')).toHaveAttribute(
      'href',
      'https://robosystems.ai/about'
    )
    expect(link('About')).toHaveAttribute('target', '_blank')
  })

  it('serves About itself on robosystems', async () => {
    await renderAs('robosystems')
    expect(link('About')).toHaveAttribute('href', '/about')
    expect(link('About')).not.toHaveAttribute('target')
  })
})

describe('LandingFooter applications', () => {
  afterEach(() => {
    vi.doUnmock('../../../auth-core/config')
  })

  // A footer column is the list that follows its heading.
  const column = (heading: string) =>
    screen.getByRole('heading', { name: heading })
      .nextElementSibling as HTMLElement

  it('lists xbrlkit after the three apps, as an external link', async () => {
    await renderAs('robosystems')
    const apps = within(column('Applications'))
      .getAllByRole('link')
      .map((a) => a.textContent)
    expect(apps).toEqual([
      'RoboSystems',
      'RoboLedger',
      'RoboInvestor',
      'xbrlkit',
    ])

    const xbrlkit = within(column('Applications')).getByRole('link', {
      name: 'xbrlkit',
    })
    expect(xbrlkit).toHaveAttribute('href', 'https://xbrlkit.com')
    expect(xbrlkit).toHaveAttribute('target', '_blank')
    expect(xbrlkit).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('no longer lists xbrlkit under Company', async () => {
    await renderAs('roboledger')
    expect(
      within(column('Company')).queryByRole('link', { name: 'xbrlkit' })
    ).toBeNull()
  })
})

describe('LandingFooter Harbinger credit', () => {
  afterEach(() => {
    vi.doUnmock('../../../auth-core/config')
  })

  it.each(Object.keys(APPS))(
    'credits Harbinger FinLab from %s, as an external link',
    async (app) => {
      await renderAs(app)
      const harbinger = link('Harbinger FinLab')
      expect(harbinger).toHaveAttribute('href', 'https://harbinger.finance')
      expect(harbinger).toHaveAttribute('target', '_blank')
      expect(harbinger).toHaveAttribute('rel', 'noopener noreferrer')
    }
  )
})

describe('LandingFooter Substack link', () => {
  afterEach(() => {
    vi.doUnmock('../../../auth-core/config')
  })

  it.each(Object.keys(APPS))(
    'links the RoboSystems Substack from %s, as an external link',
    async (app) => {
      await renderAs(app)
      const substack = link('RoboSystems on Substack')
      expect(substack).toHaveAttribute(
        'href',
        'https://robosystems.substack.com'
      )
      expect(substack).toHaveAttribute('target', '_blank')
      expect(substack).toHaveAttribute('rel', 'noopener noreferrer')
    }
  )
})

describe('LandingFooter attestation badge', () => {
  afterEach(() => {
    vi.doUnmock('../../../auth-core/config')
  })

  const attestation = {
    src: '/images/logos/auditor-badge.png',
    width: 535,
    height: 250,
    alt: 'Auditor SOC 2 Type 2 badge',
    caption: 'SOC 2 Type II report (Security)',
  }

  it('renders nothing when no attestation is passed', async () => {
    await renderAs('robosystems')
    expect(
      screen.queryByRole('img', { name: attestation.alt })
    ).not.toBeInTheDocument()
  })

  it.each(Object.keys(APPS))(
    'shows the badge at its intrinsic size with its caption on %s',
    async (app) => {
      await renderAs(app, { attestation })
      const badge = screen.getByRole('img', { name: attestation.alt })
      expect(badge).toHaveAttribute('width', '535')
      expect(badge).toHaveAttribute('height', '250')
      expect(badge.getAttribute('src')).toContain('auditor-badge.png')
      expect(screen.getByText(attestation.caption)).toBeInTheDocument()
      // Not a link unless an href is given.
      expect(badge.closest('a')).toBeNull()
    }
  )

  it('links the badge and caption in a new tab for an external href', async () => {
    await renderAs('roboledger', {
      attestation: { ...attestation, href: 'https://trust.robosystems.ai' },
    })
    const anchor = screen
      .getByRole('img', { name: attestation.alt })
      .closest('a')
    expect(anchor).toHaveAttribute('href', 'https://trust.robosystems.ai')
    expect(anchor).toHaveAttribute('target', '_blank')
    expect(anchor).toHaveAttribute('rel', 'noopener noreferrer')
    expect(
      within(anchor as HTMLElement).getByText(attestation.caption)
    ).toBeInTheDocument()
  })

  it('keeps a same-site href in the same tab', async () => {
    await renderAs('robosystems', {
      attestation: { ...attestation, href: '/enterprise' },
    })
    const anchor = screen
      .getByRole('img', { name: attestation.alt })
      .closest('a')
    expect(anchor).toHaveAttribute('href', '/enterprise')
    expect(anchor).not.toHaveAttribute('target')
  })
})
