import { client } from '@robosystems/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SSOManager } from '../sso'

// Mock the config module
vi.mock('../config', () => ({
  APP_CONFIGS: {
    app1: { url: 'https://app1.example.com', name: 'App 1' },
    app2: { url: 'https://app2.example.com', name: 'App 2' },
  },
  getAppConfig: vi.fn(),
  getLoginHomeUrl: () => 'https://home.example.com',
  CURRENT_APP: 'app2',
  LOGIN_HOME_APP: 'home',
}))

type MockAuthClient = {
  checkAuthentication: ReturnType<typeof vi.fn>
  generateSSOToken: ReturnType<typeof vi.fn>
  ssoExchange: ReturnType<typeof vi.fn>
  ssoComplete: ReturnType<typeof vi.fn>
}

const createMockAuthClient = (): MockAuthClient => ({
  checkAuthentication: vi.fn(),
  generateSSOToken: vi.fn(),
  ssoExchange: vi.fn(),
  ssoComplete: vi.fn(),
})

const runWithDevelopmentEnv = async (callback: () => Promise<void> | void) => {
  const originalEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'development'
  try {
    await callback()
  } finally {
    process.env.NODE_ENV = originalEnv
  }
}

const syncLocationHref = () => {
  window.location.href = `${window.location.origin}${window.location.pathname}${window.location.search || ''}${window.location.hash || ''}`
}

const NONCE_HASH = 'ab'.repeat(32)
const BROWSER_NONCE = 'cd'.repeat(32)

describe('SSOManager', () => {
  let ssoManager: SSOManager
  const mockUser = {
    id: 'user-123',
    email: 'test@example.com',
    name: 'Test User',
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    ;(client as any).checkAuthentication = vi.fn()
    ssoManager = new SSOManager('https://api.example.com')
  })

  describe('Constructor', () => {
    it('should initialize with RoboSystemsAuthClient', () => {
      expect(client.setConfig).toHaveBeenCalledWith({
        baseUrl: 'https://api.example.com',
        credentials: 'include',
        headers: {},
      })
    })
  })

  describe('checkSSOAuthentication', () => {
    it('should return user when authentication succeeds', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.checkAuthentication.mockResolvedValue(mockUser)
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.checkSSOAuthentication()

      expect(result).toEqual(mockUser)
      expect(mockAuthClient.checkAuthentication).toHaveBeenCalled()
    })

    it('should return null when authentication fails', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.checkAuthentication.mockRejectedValue(
        new Error('Unauthorized')
      )
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.checkSSOAuthentication()

      expect(result).toBeNull()
      expect(mockAuthClient.checkAuthentication).toHaveBeenCalled()
    })
  })

  describe('generateSSOToken', () => {
    it('should generate SSO token successfully', async () => {
      const mockAuthClient = createMockAuthClient()
      ;(ssoManager as any).authClient = mockAuthClient

      const mockResponse = {
        token: 'sso-token-123',
        expires_at: '2024-01-01T01:00:00Z',
        apps: ['app1', 'app2'],
      }
      mockAuthClient.generateSSOToken.mockResolvedValue(mockResponse as any)

      const result = await ssoManager.generateSSOToken()

      expect(mockAuthClient.generateSSOToken).toHaveBeenCalled()
      expect(result).toEqual(mockResponse)
    })
  })

  describe('getSSORedirectUrl', () => {
    let originalLocation: Location
    let mockSessionStorage: Storage
    let originalHistory: History
    let mockHistory: Pick<History, 'replaceState'>

    beforeEach(() => {
      // Mock window.location
      originalLocation = window.location
      delete (window as any).location
      window.location = {
        href: 'https://example.com',
        origin: 'https://example.com',
        pathname: '/',
        search: '',
        hash: '',
      } as Location

      // Mock sessionStorage
      mockSessionStorage = {
        getItem: vi.fn(),
        setItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
        key: vi.fn(),
        length: 0,
      } as Storage
      Object.defineProperty(window, 'sessionStorage', {
        value: mockSessionStorage,
        writable: true,
      })

      // Mock history to avoid cross-origin errors
      originalHistory = window.history
      mockHistory = {
        replaceState: vi.fn((_, __, url?: string) => {
          if (url) {
            window.location.href = url
            const parsedUrl = new URL(url)
            window.location.search = parsedUrl.search
            window.location.pathname = parsedUrl.pathname
          }
        }),
      }
      Object.defineProperty(window, 'history', {
        value: mockHistory,
        writable: true,
      })
    })

    afterEach(() => {
      window.location = originalLocation
      Object.defineProperty(window, 'history', {
        value: originalHistory,
      })
    })

    it('should generate SSO redirect URL successfully', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.generateSSOToken.mockResolvedValue({
        token: 'sso-token-123',
        expires_at: '2024-01-01T01:00:00Z',
        apps: ['app1', 'app2'],
      })
      mockAuthClient.ssoExchange.mockResolvedValue({
        session_id: 'session-123',
      })
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.getSSORedirectUrl(
        'app1',
        'https://example.com/dashboard',
        { nonceHash: NONCE_HASH }
      )

      expect(mockAuthClient.generateSSOToken).toHaveBeenCalled()
      expect(mockAuthClient.ssoExchange).toHaveBeenCalledWith(
        'sso-token-123',
        'app1',
        NONCE_HASH
      )
      expect(result).toBe(
        'https://app1.example.com/login?session_id=session-123&returnUrl=https%3A%2F%2Fexample.com%2Fdashboard'
      )
      // The return path travels only in the URL; no hint is left in this
      // tab for a later handoff to misread.
      expect(mockSessionStorage.setItem).not.toHaveBeenCalled()
    })

    it('should handle sessionStorage errors gracefully', async () => {
      await runWithDevelopmentEnv(async () => {
        const mockAuthClient = createMockAuthClient()
        mockAuthClient.generateSSOToken.mockResolvedValue({
          token: 'sso-token-123',
          expires_at: '2024-01-01T01:00:00Z',
          apps: ['app1'],
        })
        mockAuthClient.ssoExchange.mockResolvedValue({
          session_id: 'session-123',
        })
        ;(ssoManager as any).authClient = mockAuthClient
        mockSessionStorage.setItem = vi.fn().mockImplementation(() => {
          throw new Error('Storage error')
        })

        // Mock console.debug to avoid noise
        const consoleSpy = vi
          .spyOn(console, 'debug')
          .mockImplementation(() => {})

        const result = await ssoManager.getSSORedirectUrl('app1', undefined, {
          nonceHash: NONCE_HASH,
        })

        expect(result).toBe(
          'https://app1.example.com/login?session_id=session-123'
        )
        expect(mockSessionStorage.setItem).not.toHaveBeenCalled()

        consoleSpy.mockRestore()
      })
    })

    it('mints an unbound handoff, the kind an app on an older core completes, when no nonce hash is given', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.generateSSOToken.mockResolvedValue({
        token: 'sso-token-123',
        expires_at: '2024-01-01T01:00:00Z',
        apps: ['app1'],
      })
      mockAuthClient.ssoExchange.mockResolvedValue({
        session_id: 'session-123',
      })
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.getSSORedirectUrl('app1', '/settings')

      expect(mockAuthClient.ssoExchange).toHaveBeenCalledWith(
        'sso-token-123',
        'app1',
        undefined
      )
      expect(result).toBe(
        'https://app1.example.com/login?session_id=session-123&returnUrl=%2Fsettings'
      )
    })

    it('falls back to the target login page, without a return path it would not navigate to, when no handoff can be minted', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.generateSSOToken.mockRejectedValue(new Error('offline'))
      ;(ssoManager as any).authClient = mockAuthClient

      await ssoManager.navigateToApp('app1', 'https://evil.example.com/steal')

      expect(window.location.href).toBe('https://app1.example.com/login')
    })

    it('should throw error for unknown app', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.generateSSOToken.mockResolvedValue({
        token: 'sso-token-123',
        expires_at: '2024-01-01T01:00:00Z',
        apps: ['app1', 'app2'],
      })
      ;(ssoManager as any).authClient = mockAuthClient

      await expect(ssoManager.getSSORedirectUrl('unknown-app')).rejects.toThrow(
        'Unknown app: unknown-app'
      )
    })

    it('should generate URL without return URL', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.generateSSOToken.mockResolvedValue({
        token: 'sso-token-123',
        expires_at: '2024-01-01T01:00:00Z',
        apps: ['app1'],
      })
      mockAuthClient.ssoExchange.mockResolvedValue({
        session_id: 'session-123',
      })
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.getSSORedirectUrl('app1', undefined, {
        nonceHash: NONCE_HASH,
      })

      expect(result).toBe(
        'https://app1.example.com/login?session_id=session-123'
      )
      expect(mockSessionStorage.setItem).not.toHaveBeenCalledWith(
        'sso_return_url',
        expect.anything()
      )
    })

    it('should skip sessionStorage hints when persistSessionHints is false', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.generateSSOToken.mockResolvedValue({
        token: 'sso-token-123',
        expires_at: '2024-01-01T01:00:00Z',
        apps: ['app1'],
      })
      mockAuthClient.ssoExchange.mockResolvedValue({
        session_id: 'session-123',
      })
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.getSSORedirectUrl('app1', '/settings', {
        persistSessionHints: false,
        nonceHash: NONCE_HASH,
      })

      // The URL still carries everything the destination needs; only this
      // tab's unreadable backup copy is skipped.
      expect(result).toBe(
        'https://app1.example.com/login?session_id=session-123&returnUrl=%2Fsettings'
      )
      expect(mockSessionStorage.setItem).not.toHaveBeenCalled()
    })
  })

  describe('handleSSOLogin', () => {
    let originalLocation: Location
    let mockSessionStorage: Storage
    let originalHistory: History
    let mockHistory: Pick<History, 'replaceState'>

    beforeEach(() => {
      // Mock window.location
      originalLocation = window.location
      delete (window as any).location
      window.location = {
        href: 'https://app1.example.com/login?session_id=session-123&returnUrl=%2Fdashboard',
        origin: 'https://app1.example.com',
        pathname: '/login',
        search: '?session_id=session-123&returnUrl=%2Fdashboard',
        hash: '',
      } as any

      originalHistory = window.history
      mockHistory = {
        replaceState: vi.fn(),
      }
      Object.defineProperty(window, 'history', {
        value: mockHistory,
        writable: true,
      })

      // Mock sessionStorage, holding the nonce this browser minted when it
      // started the bridge
      mockSessionStorage = {
        getItem: vi.fn((key: string) =>
          key === 'sso_browser_nonce' ? BROWSER_NONCE : null
        ),
        setItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
        key: vi.fn(),
        length: 0,
      } as Storage
      Object.defineProperty(window, 'sessionStorage', {
        value: mockSessionStorage,
        writable: true,
      })

      // Mock setTimeout
      vi.useFakeTimers()
    })

    afterEach(() => {
      window.location = originalLocation
      Object.defineProperty(window, 'history', {
        value: originalHistory,
      })
      vi.useRealTimers()
    })

    it('should complete SSO login successfully', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.ssoComplete.mockResolvedValue({
        user: mockUser,
      } as any)
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.handleSSOLogin()

      expect(mockAuthClient.ssoComplete).toHaveBeenCalledWith(
        'session-123',
        BROWSER_NONCE
      )
      expect(result).toEqual(mockUser)
      expect(mockSessionStorage.removeItem).toHaveBeenCalledWith(
        'sso_browser_nonce'
      )
      expect(mockHistory.replaceState).toHaveBeenCalledWith(
        {},
        '',
        'https://app1.example.com/login'
      )
      expect(mockSessionStorage.removeItem).toHaveBeenCalledWith(
        'sso_target_app'
      )
      expect(mockSessionStorage.removeItem).toHaveBeenCalledWith(
        'sso_return_url'
      )

      // Should navigate after delay
      vi.advanceTimersByTime(100)
      expect(window.location.href).toBe('/dashboard')
    })

    it('ignores a sessionStorage return hint left by an earlier handoff', async () => {
      // Mock URL without returnUrl param
      window.location.search = '?session_id=session-123'
      syncLocationHref()
      const hrefBeforeLogin = window.location.href

      const mockAuthClient = createMockAuthClient()
      mockAuthClient.ssoComplete.mockResolvedValue({
        user: mockUser,
      } as any)
      ;(ssoManager as any).authClient = mockAuthClient
      mockSessionStorage.getItem = vi.fn().mockReturnValue('/fallback')

      const result = await ssoManager.handleSSOLogin()

      expect(result).toEqual(mockUser)
      expect(mockSessionStorage.getItem).not.toHaveBeenCalledWith(
        'sso_return_url'
      )
      vi.advanceTimersByTime(100)
      expect(window.location.href).toBe(hrefBeforeLogin)
    })

    // A crafted SSO link controls `returnUrl` outright, so anything that isn't
    // a same-origin path has to be dropped rather than navigated to.
    it.each([
      ['an absolute URL', 'https%3A%2F%2Fevil.example.com%2Fsteal'],
      ['a protocol-relative URL', '%2F%2Fevil.example.com%2Fsteal'],
      ['a backslash-escaped host', '%2F%5Cevil.example.com%2Fsteal'],
      ['a javascript: payload', 'javascript%3Aalert(document.domain)'],
      // Browsers strip tab/CR/LF before parsing, so each of these resolves
      // to "//evil.example.com/steal" (another host).
      [
        'a tab-split protocol-relative URL',
        '%2F%09%2Fevil.example.com%2Fsteal',
      ],
      ['a LF-split protocol-relative URL', '%2F%0A%2Fevil.example.com%2Fsteal'],
      ['a CR-split protocol-relative URL', '%2F%0D%2Fevil.example.com%2Fsteal'],
    ])('should not navigate to %s in returnUrl', async (_label, encoded) => {
      window.location.search = `?session_id=session-123&returnUrl=${encoded}`
      syncLocationHref()
      const hrefBeforeLogin = window.location.href

      const mockAuthClient = createMockAuthClient()
      mockAuthClient.ssoComplete.mockResolvedValue({
        user: mockUser,
      } as any)
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.handleSSOLogin()

      expect(result).toEqual(mockUser)
      vi.advanceTimersByTime(100)
      expect(window.location.href).toBe(hrefBeforeLogin)
    })

    it('should not navigate to a hostile sessionStorage fallback', async () => {
      window.location.search = '?session_id=session-123'
      syncLocationHref()
      const hrefBeforeLogin = window.location.href

      const mockAuthClient = createMockAuthClient()
      mockAuthClient.ssoComplete.mockResolvedValue({
        user: mockUser,
      } as any)
      ;(ssoManager as any).authClient = mockAuthClient
      mockSessionStorage.getItem = vi
        .fn()
        .mockReturnValue('https://evil.example.com/steal')

      const result = await ssoManager.handleSSOLogin()

      expect(result).toEqual(mockUser)
      vi.advanceTimersByTime(100)
      expect(window.location.href).toBe(hrefBeforeLogin)
    })

    it('should handle sessionStorage read errors gracefully', async () => {
      await runWithDevelopmentEnv(async () => {
        mockSessionStorage.getItem = vi.fn().mockImplementation(() => {
          throw new Error('Storage error')
        })

        const mockAuthClient = createMockAuthClient()
        mockAuthClient.ssoComplete.mockResolvedValue({
          user: mockUser,
        } as any)
        ;(ssoManager as any).authClient = mockAuthClient

        // Mock console.debug
        const consoleSpy = vi
          .spyOn(console, 'debug')
          .mockImplementation(() => {})

        const result = await ssoManager.handleSSOLogin()

        // Without a readable nonce there is no bridge of this browser's to
        // complete; the handoff is left alone.
        expect(result).toBeNull()
        expect(mockAuthClient.ssoComplete).not.toHaveBeenCalled()

        consoleSpy.mockRestore()
      })
    })

    it('ignores a session_id this browser never asked for', async () => {
      mockSessionStorage.getItem = vi.fn().mockReturnValue(null)
      const mockAuthClient = createMockAuthClient()
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.handleSSOLogin()

      expect(result).toBeNull()
      expect(mockAuthClient.ssoComplete).not.toHaveBeenCalled()
      // The foreign handoff is stripped from the URL rather than redeemed.
      expect(mockHistory.replaceState).toHaveBeenCalledWith(
        {},
        '',
        'https://app1.example.com/login'
      )
    })

    it('should return null when no session ID in URL', async () => {
      window.location.search = ''
      syncLocationHref()

      const mockAuthClient = createMockAuthClient()
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.handleSSOLogin()

      expect(result).toBeNull()
      expect(mockAuthClient.ssoComplete).not.toHaveBeenCalled()
    })

    it('should handle SSO completion errors', async () => {
      const mockAuthClient = createMockAuthClient()
      mockAuthClient.ssoComplete.mockRejectedValue(new Error('SSO failed'))
      ;(ssoManager as any).authClient = mockAuthClient

      // Mock console.debug
      const consoleSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})

      const result = await ssoManager.handleSSOLogin()

      expect(result).toBeNull()
      expect(mockHistory.replaceState).toHaveBeenCalledWith(
        {},
        '',
        'https://app1.example.com/login'
      )
      expect(mockSessionStorage.removeItem).toHaveBeenCalledWith(
        'sso_target_app'
      )
      expect(mockSessionStorage.removeItem).toHaveBeenCalledWith(
        'sso_return_url'
      )

      consoleSpy.mockRestore()
    })

    it('should handle sessionStorage cleanup errors gracefully', async () => {
      await runWithDevelopmentEnv(async () => {
        const mockAuthClient = createMockAuthClient()
        mockAuthClient.ssoComplete.mockResolvedValue({
          user: mockUser,
        } as any)
        ;(ssoManager as any).authClient = mockAuthClient
        mockSessionStorage.removeItem = vi.fn().mockImplementation(() => {
          throw new Error('Storage error')
        })

        // Mock console.debug
        const consoleSpy = vi
          .spyOn(console, 'debug')
          .mockImplementation(() => {})

        const result = await ssoManager.handleSSOLogin()

        expect(result).toEqual(mockUser)
        expect(consoleSpy).toHaveBeenCalledWith(
          '[SSO] sessionStorage cleanup failed',
          expect.any(Error)
        )

        consoleSpy.mockRestore()
      })
    })

    it('should not navigate when return URL matches current path', async () => {
      window.location.search = '?session_id=session-123&returnUrl=%2Flogin'
      syncLocationHref()

      const mockAuthClient = createMockAuthClient()
      mockAuthClient.ssoComplete.mockResolvedValue({
        user: mockUser,
      } as any)
      ;(ssoManager as any).authClient = mockAuthClient

      const result = await ssoManager.handleSSOLogin()

      expect(result).toEqual(mockUser)
      expect(mockHistory.replaceState).toHaveBeenCalledWith(
        {},
        '',
        'https://app1.example.com/login'
      )
      vi.advanceTimersByTime(100)
    })
  })
})
