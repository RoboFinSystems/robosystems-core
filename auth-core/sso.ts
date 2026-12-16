import { useMemo } from 'react'
import { RoboSystemsAuthClient } from './client'
import { APP_CONFIGS, CURRENT_APP, LOGIN_HOME_APP } from './config'
import {
  buildHomeBridgeUrl,
  buildLoginHomeUrl,
  buildReturnTo,
  isSafeRelativePath,
} from './login-home'
import type { AppConfig, AuthUser } from './types'

/** Where the browser that starts a bridge keeps the nonce it minted. */
const BROWSER_NONCE_KEY = 'sso_browser_nonce'

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * Mint the nonce that binds a bridge to this browser and return its SHA-256.
 *
 * The nonce stays in this origin's sessionStorage; only the hash travels to
 * the login home and into the exchange. Completion presents the nonce, so a
 * handoff minted elsewhere cannot be redeemed here. Returns null where the
 * platform cannot mint one; such a browser cannot complete a handoff.
 */
export async function mintBrowserNonce(): Promise<string | null> {
  try {
    const nonce = toHex(crypto.getRandomValues(new Uint8Array(32)))
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(nonce)
    )
    sessionStorage.setItem(BROWSER_NONCE_KEY, nonce)
    return toHex(new Uint8Array(digest))
  } catch (error) {
    debugLog('browser nonce unavailable', error)
    return null
  }
}

/** True when this browser started a bridge it has not completed yet. */
export function hasPendingBridge(): boolean {
  try {
    return Boolean(sessionStorage.getItem(BROWSER_NONCE_KEY))
  } catch {
    return false
  }
}

function takeBrowserNonce(): string | null {
  let nonce: string | null
  try {
    nonce = sessionStorage.getItem(BROWSER_NONCE_KEY)
  } catch {
    return null
  }
  try {
    sessionStorage.removeItem(BROWSER_NONCE_KEY)
  } catch (error) {
    debugLog('browser nonce could not be cleared', error)
  }
  return nonce
}

function appConfigFor(targetApp: string): AppConfig {
  if (!Object.hasOwn(APP_CONFIGS, targetApp)) {
    throw new Error(`Unknown app: ${targetApp}`)
  }
  return APP_CONFIGS[targetApp]
}

/**
 * The target's login page, which starts a bound bridge of its own (through
 * the login home) for `returnUrl`.
 */
function boundBridgeEntryUrl(appConfig: AppConfig, returnUrl?: string): string {
  const url = new URL('/login', appConfig.url)
  if (returnUrl && isSafeRelativePath(returnUrl)) {
    url.searchParams.set('return_to', returnUrl)
  }
  return url.toString()
}

// Configuration constants
const NAVIGATION_DELAY_MS = 100 // 100ms delay for navigation

// Debug logging helper
const debugLog = (message: string, error?: unknown) => {
  if (process.env.NODE_ENV === 'development') {
    console.debug(`[SSO] ${message}`, error)
  }
}

/**
 * Reduce a `returnUrl` to a same-origin path, or reject it.
 *
 * The value reaches us from a query parameter, so it is attacker-controlled
 * on any crafted link. Cross-app returns don't need anything but a bare
 * absolute path — `getSSORedirectUrl` hands the path to the *target* app,
 * which resolves it against its own origin. The check is the package's one
 * validator, `isSafeRelativePath` (shared with the login home).
 */
const sanitizeReturnUrl = (returnUrl: string | null): string | null =>
  returnUrl && isSafeRelativePath(returnUrl) ? returnUrl : null

export interface SSORedirectUrlOptions {
  /**
   * @deprecated No effect. The return path travels only in the handoff URL;
   * a sessionStorage copy was never readable by the target app (every app is
   * its own origin) and misrouted later handoffs into the *source* app.
   */
  persistSessionHints?: boolean
  /**
   * SHA-256 of the nonce the target app minted when it started this bridge
   * (`?nonce_hash=` on the login home). With it, the handoff is bound to
   * that browser. Without it, the handoff is unbound: an app on an older
   * core completes it, and an app on this one ignores it and starts a bound
   * bridge of its own.
   */
  nonceHash?: string
}

/** Keys an older version wrote; cleared on every handoff completion. */
const LEGACY_SSO_HINT_KEYS = ['sso_target_app', 'sso_return_url']

const clearLegacySsoHints = () => {
  try {
    for (const key of LEGACY_SSO_HINT_KEYS) sessionStorage.removeItem(key)
  } catch (error) {
    // Storage access error - continue silently
    debugLog('sessionStorage cleanup failed', error)
  }
}

/**
 * On the login home: go back to the product app the browser was switched from
 * for a handoff bound to this browser. Resolves false, leaving the page where
 * it is, when there is no such app or this browser cannot hold a nonce.
 *
 * One round at most: the product app answers with a `session_id` or with
 * `reason=bridge_failed`, and neither carries `from_app`.
 */
export async function startHomeBridge(
  fromApp: string | null,
  path?: string | null
): Promise<boolean> {
  if (!fromApp || !buildHomeBridgeUrl(fromApp, '')) {
    return false
  }
  const nonceHash = await mintBrowserNonce()
  const url = nonceHash && buildHomeBridgeUrl(fromApp, nonceHash, path)
  if (!url) {
    return false
  }
  window.location.replace(url)
  return true
}

export class SSOManager {
  private authClient: RoboSystemsAuthClient

  constructor(apiUrl: string) {
    this.authClient = new RoboSystemsAuthClient(apiUrl)
  }

  /**
   * Check if user is already authenticated via SSO
   */
  async checkSSOAuthentication(): Promise<AuthUser | null> {
    try {
      return await this.authClient.checkAuthentication()
    } catch {
      return null
    }
  }

  /**
   * Generate SSO token for cross-app authentication
   */
  async generateSSOToken() {
    return await this.authClient.generateSSOToken()
  }

  /**
   * Get SSO redirect URL using secure POST-based flow
   */
  async getSSORedirectUrl(
    targetApp: string,
    returnUrl?: string,
    options: SSORedirectUrlOptions = {}
  ): Promise<string> {
    const appConfig = appConfigFor(targetApp)

    // The login home completes only a handoff it started, and has no other
    // app to start one through. Send the browser there saying where it came
    // from, and let it come back for a bound handoff if it needs one.
    if (
      targetApp === LOGIN_HOME_APP &&
      !options.nonceHash &&
      CURRENT_APP !== LOGIN_HOME_APP
    ) {
      return buildLoginHomeUrl('login', {
        returnTo: buildReturnTo(LOGIN_HOME_APP, returnUrl),
        fromApp: CURRENT_APP,
      })
    }

    const ssoData = await this.generateSSOToken()

    // Step 1: Exchange SSO token for secure session ID, bound to the browser
    // that minted the nonce when there is one
    const exchangeResult = await this.authClient.ssoExchange(
      ssoData.token,
      targetApp,
      options.nonceHash
    )

    // Step 2: Create URL that will trigger the POST-based flow
    const url = new URL('/login', appConfig.url)

    // Pass session ID via URL parameters for cross-domain compatibility
    url.searchParams.set('session_id', exchangeResult.session_id)
    if (returnUrl) {
      url.searchParams.set('returnUrl', returnUrl)
    }

    return url.toString()
  }

  /**
   * Handle SSO login using secure POST-based flow
   */
  async handleSSOLogin(): Promise<AuthUser | null> {
    // Check for session ID from URL parameters (cross-domain compatible)
    const urlParams = new URLSearchParams(window.location.search)
    const sessionId = urlParams.get('session_id')
    // The return path comes only from the handoff URL. With none, the
    // caller's own default landing applies.
    const returnUrl = urlParams.get('returnUrl')

    const finalSessionId = sessionId // Only use URL parameter for session ID
    const finalReturnUrl = sanitizeReturnUrl(returnUrl)

    if (!finalSessionId) {
      return null
    }

    // Only a bridge this browser started is completed here: the nonce it
    // minted proves it. A session_id arriving without one came from a link,
    // not from this browser's bridge, and is left alone.
    const nonce = takeBrowserNonce()
    if (!nonce) {
      debugLog('session_id present without a pending bridge; ignoring it')
      const newUrl = new URL(window.location.href)
      newUrl.searchParams.delete('session_id')
      newUrl.searchParams.delete('returnUrl')
      window.history.replaceState({}, '', newUrl.toString())
      return null
    }

    try {
      // Complete SSO authentication using session ID
      const authResponse = await this.authClient.ssoComplete(
        finalSessionId,
        nonce
      )

      // Clean up both URL parameters and session storage
      if (sessionId) {
        // Clean up URL parameters
        const newUrl = new URL(window.location.href)
        newUrl.searchParams.delete('session_id')
        newUrl.searchParams.delete('returnUrl')
        window.history.replaceState({}, '', newUrl.toString())
      }

      clearLegacySsoHints()

      // Handle return URL if provided
      if (finalReturnUrl && finalReturnUrl !== window.location.pathname) {
        // Delay navigation to allow authentication to complete
        setTimeout(() => {
          window.location.href = finalReturnUrl
        }, NAVIGATION_DELAY_MS)
      }

      return authResponse.user
    } catch (error) {
      // Clean up both URL parameters and session storage on error
      if (sessionId) {
        const newUrl = new URL(window.location.href)
        newUrl.searchParams.delete('session_id')
        newUrl.searchParams.delete('returnUrl')
        window.history.replaceState({}, '', newUrl.toString())
      }

      clearLegacySsoHints()

      // Log errors for monitoring in production (sanitized)
      if (process.env.NODE_ENV === 'development') {
        console.error('SSO login failed:', this.sanitizeErrorForLogging(error))
      } else {
        // Production error monitoring - log sanitized errors for observability
        console.error('SSO authentication failed:', {
          timestamp: new Date().toISOString(),
          error: this.sanitizeErrorForLogging(error),
          user_agent: navigator?.userAgent || 'unknown',
        })
      }
      return null
    }
  }

  /**
   * Get available apps for the authenticated user
   */
  getAvailableApps(): AppConfig[] {
    return Object.values(APP_CONFIGS)
  }

  /**
   * Sanitize error objects for safe logging in development
   */
  private sanitizeErrorForLogging(error: unknown): any {
    if (error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        // Exclude potentially sensitive stack traces in some cases
        stack: error.stack?.split('\n').slice(0, 3).join('\n') + '...',
      }
    }
    if (typeof error === 'object' && error !== null) {
      // Remove any fields that might contain sensitive data
      const sanitized = { ...error } as any
      delete sanitized.token
      delete sanitized.session_id
      delete sanitized.password
      delete sanitized.key
      return sanitized
    }
    return String(error)
  }

  /**
   * Navigate to another app with secure SSO.
   *
   * With the target's `nonceHash` (the login home's case), the handoff is
   * bound to that browser; see `SSORedirectUrlOptions.nonceHash` for the
   * case without one. If the handoff cannot be minted, the browser goes to
   * the target's login page to start a bridge of its own.
   */
  async navigateToApp(
    targetApp: string,
    returnUrl?: string,
    options: SSORedirectUrlOptions = {}
  ) {
    const appConfig = appConfigFor(targetApp)

    try {
      window.location.href = await this.getSSORedirectUrl(
        targetApp,
        returnUrl,
        options
      )
    } catch (error) {
      if (process.env.NODE_ENV === 'development') {
        console.error('Failed to navigate to app:', error)
      }
      debugLog('SSO navigation failed, attempting fallback', error)
      // Fallback to direct navigation
      try {
        window.location.href = boundBridgeEntryUrl(appConfig, returnUrl)
      } catch (locationError) {
        if (process.env.NODE_ENV === 'development') {
          console.error('Fallback navigation failed:', locationError)
        }
        debugLog('All navigation methods failed', locationError)
        // Final fallback using window.open
        window.open(appConfig.url, '_self')
      }
    }
  }
}

/**
 * Hook for SSO functionality
 */
export function useSSO(apiUrl: string) {
  const ssoManager = useMemo(() => new SSOManager(apiUrl), [apiUrl])

  return useMemo(
    () => ({
      checkSSOAuthentication: () => ssoManager.checkSSOAuthentication(),
      handleSSOLogin: () => ssoManager.handleSSOLogin(),
      getSSORedirectUrl: (
        targetApp: string,
        returnUrl?: string,
        options?: SSORedirectUrlOptions
      ) => ssoManager.getSSORedirectUrl(targetApp, returnUrl, options),
      navigateToApp: (
        targetApp: string,
        returnUrl?: string,
        options?: SSORedirectUrlOptions
      ) => ssoManager.navigateToApp(targetApp, returnUrl, options),
      getAvailableApps: () => ssoManager.getAvailableApps(),
    }),
    [ssoManager]
  )
}
