// Cross-app handoff against the real @robosystems/client.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  API,
  json,
  seedToken,
  stubFetch,
  type FetchStub,
} from '../../test/sdk-fetch'
import { SSOManager, startHomeBridge } from '../sso'

// A product app, as the switcher sees it; tests flip it to the login home.
const current = vi.hoisted(() => ({ app: 'robosystems' }))
vi.mock('../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config')>()
  return {
    ...actual,
    get CURRENT_APP() {
      return current.app
    },
  }
})

const ME = { id: 'u1', email: 'a@b.c' }
const NONCE_HASH = 'ab'.repeat(32)
const BROWSER_NONCE = 'cd'.repeat(32)
let net: FetchStub
let loc: { href: string; search: string; pathname: string }
const realLocation = window.location

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  net = stubFetch((req) => {
    if (req.url.endsWith('/v1/auth/sso-token')) {
      return json(200, { token: 'sso-tok', expires_at: 'x', apps: [] })
    }
    if (req.url.endsWith('/v1/auth/sso-exchange')) {
      return json(200, { session_id: 'sess-1', redirect_url: 'x' })
    }
    if (req.url.endsWith('/v1/auth/sso-complete')) {
      return json(200, { user: ME, token: 't', expires_in: 1800 })
    }
    return json(404, { detail: 'not found' })
  })
  loc = {
    href: 'https://robosystems.ai/login',
    search: '',
    pathname: '/login',
  }
  Object.defineProperty(window, 'location', {
    value: loc,
    writable: true,
    configurable: true,
  })
  vi.spyOn(window.history, 'replaceState').mockImplementation(() => undefined)
})
afterEach(() => {
  Object.defineProperty(window, 'location', {
    value: realLocation,
    writable: true,
    configurable: true,
  })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the return path travels only in the handoff URL', () => {
  it('a handoff out of this app leaves no hint behind', async () => {
    seedToken('tok')
    const sso = new SSOManager(API)
    const url = await sso.getSSORedirectUrl('roboledger', '/ledger/close', {
      nonceHash: NONCE_HASH,
    })
    expect(new URL(url).searchParams.get('returnUrl')).toBe('/ledger/close')
    const exchange = net.requests('POST', '/v1/auth/sso-exchange')
    expect(exchange).toHaveLength(1)
    expect((await exchange[0].json()).browser_nonce_hash).toBe(NONCE_HASH)

    await sso.navigateToApp('roboledger', '/graphs/new', {
      nonceHash: NONCE_HASH,
    })
    expect(new URL(loc.href).searchParams.get('session_id')).toBe('sess-1')

    expect(sessionStorage.getItem('sso_return_url')).toBeNull()
    expect(sessionStorage.getItem('sso_target_app')).toBeNull()
  })

  it('without the nonce this browser minted, a handoff is not completed', async () => {
    seedToken('tok')
    loc.search = '?session_id=sess-1'
    loc.href = 'https://robosystems.ai/login?session_id=sess-1'

    const user = await new SSOManager(API).handleSSOLogin()

    expect(user).toBeNull()
    expect(net.requests('POST', '/v1/auth/sso-complete')).toHaveLength(0)
  })

  it('a handoff into this app with no returnUrl never navigates, whatever sessionStorage holds', async () => {
    // Left by an older version, or by any earlier hop out of this tab.
    sessionStorage.setItem('sso_return_url', '/graphs/new')
    sessionStorage.setItem('sso_browser_nonce', BROWSER_NONCE)
    loc.search = '?session_id=sess-1'
    loc.href = 'https://robosystems.ai/login?session_id=sess-1'

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const user = await new SSOManager(API).handleSSOLogin()
    vi.advanceTimersByTime(500)

    expect(user?.id).toBe('u1')
    expect(loc.href).toBe('https://robosystems.ai/login?session_id=sess-1')
    const complete = net.requests('POST', '/v1/auth/sso-complete')
    expect(complete).toHaveLength(1)
    expect((await complete[0].json()).browser_nonce).toBe(BROWSER_NONCE)
    // The nonce is single-use.
    expect(sessionStorage.getItem('sso_browser_nonce')).toBeNull()
    // The stale key is cleared on the way through.
    expect(sessionStorage.getItem('sso_return_url')).toBeNull()
  })

  it('a handoff with a returnUrl still lands on it', async () => {
    sessionStorage.setItem('sso_browser_nonce', BROWSER_NONCE)
    loc.search = '?session_id=sess-1&returnUrl=%2Freports'
    loc.href = 'https://robosystems.ai/login' + loc.search

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await new SSOManager(API).handleSSOLogin()
    vi.advanceTimersByTime(500)
    expect(loc.href).toBe('/reports')
  })
})

describe('switching from a product app to the login home', () => {
  afterEach(() => {
    current.app = 'robosystems'
  })

  it('sends the browser there naming the app it left, with no handoff to ignore', async () => {
    current.app = 'roboinvestor'
    seedToken('tok')

    await new SSOManager(API).navigateToApp('robosystems', '/settings')

    const url = new URL(loc.href)
    expect(url.origin + url.pathname).toBe('https://robosystems.ai/login')
    expect(url.searchParams.get('from_app')).toBe('roboinvestor')
    expect(url.searchParams.get('return_to')).toBe('robosystems:/settings')
    expect(url.searchParams.get('session_id')).toBeNull()
    expect(net.requests('POST', '/v1/auth/sso-token')).toHaveLength(0)
  })

  it('mints a bound handoff when the login home asks for one', async () => {
    current.app = 'roboinvestor'
    seedToken('tok')

    const url = new URL(
      await new SSOManager(API).getSSORedirectUrl('robosystems', '/settings', {
        nonceHash: NONCE_HASH,
      })
    )

    expect(url.searchParams.get('session_id')).toBe('sess-1')
    expect(url.searchParams.get('from_app')).toBeNull()
    const [exchange] = net.requests('POST', '/v1/auth/sso-exchange')
    expect((await exchange.json()).browser_nonce_hash).toBe(NONCE_HASH)
  })

  it('the login home asks that app, then completes the handoff it gets back', async () => {
    const replace = vi.fn()
    Object.assign(loc, { replace })

    expect(await startHomeBridge('roboinvestor', '/settings')).toBe(true)

    const asked = new URL(replace.mock.calls[0][0] as string)
    expect(asked.origin + asked.pathname).toBe('https://roboinvestor.ai/login')
    expect(asked.searchParams.get('nonce_hash')).toMatch(/^[0-9a-f]{64}$/)
    const nonce = sessionStorage.getItem('sso_browser_nonce')
    expect(nonce).not.toBe(asked.searchParams.get('nonce_hash'))

    loc.search = '?session_id=sess-1'
    loc.href = 'https://robosystems.ai/login?session_id=sess-1'
    expect(await new SSOManager(API).handleSSOLogin()).not.toBeNull()
    const [complete] = net.requests('POST', '/v1/auth/sso-complete')
    expect((await complete.json()).browser_nonce).toBe(nonce)
  })

  it.each([null, 'evilapp', 'robosystems'])(
    'stays put when the app named is %s',
    async (fromApp) => {
      const replace = vi.fn()
      Object.assign(loc, { replace })
      expect(await startHomeBridge(fromApp)).toBe(false)
      expect(replace).not.toHaveBeenCalled()
      expect(sessionStorage.getItem('sso_browser_nonce')).toBeNull()
    }
  )
})
