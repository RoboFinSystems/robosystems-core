import { APP_CONFIGS, getLoginHomeUrl, LOGIN_HOME_APP } from './config'

/**
 * Helpers for the centralized login home.
 *
 * Interactive auth (login/register/verify/reset) renders on one designated
 * app — the "login home" — and product apps redirect to it carrying a
 * `return_to` value so the user is bridged back after authenticating.
 *
 * `return_to` grammar: `app` or `app:/path`. The app segment is validated
 * against APP_CONFIGS; the path must be a same-app relative path. Never a
 * free-form URL — an open redirect on a login surface is a phishing
 * amplifier.
 */

export interface ParsedReturnTo {
  app: string
  /** Relative path on the target app, or null for its default landing. */
  path: string | null
}

/**
 * True when `path` is a same-app relative path. Rejects scheme-relative
 * URLs ("//host"), absolute URLs, backslashes (browsers normalize
 * "/\host" to "//host"), and ASCII tab/newline characters (browsers
 * strip those before URL parsing, so "/<TAB>/host" would normalize
 * to "//host").
 */
export function isSafeRelativePath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//')) {
    return false
  }
  return !/[\\\t\n\r]/.test(path)
}

/** Build a `return_to` value. An unsafe path degrades to app-only. */
export function buildReturnTo(app: string, path?: string | null): string {
  if (path && isSafeRelativePath(path)) {
    return `${app}:${path}`
  }
  return app
}

/**
 * Parse a raw `return_to` query value (already URL-decoded by
 * URLSearchParams — do not decode again). Unknown apps return null;
 * an unsafe path degrades to the app's default landing.
 */
export function parseReturnTo(
  raw: string | null | undefined
): ParsedReturnTo | null {
  if (!raw) {
    return null
  }
  const separator = raw.indexOf(':')
  const app = separator === -1 ? raw : raw.slice(0, separator)
  const path = separator === -1 ? null : raw.slice(separator + 1)

  if (!Object.hasOwn(APP_CONFIGS, app)) {
    return null
  }
  if (path !== null && !isSafeRelativePath(path)) {
    return { app, path: null }
  }
  return { app, path }
}

export interface LoginHomeUrlOptions {
  /** `return_to` value (build with buildReturnTo). */
  returnTo?: string
  /** Sign-in notice key (e.g. session_expired) rendered by the login home. */
  reason?: string
  /**
   * Query params to carry through to the login home (e.g. `invite`).
   * Params owned by the redirect/bridge flow are dropped.
   */
  forwardParams?: URLSearchParams
  /**
   * SHA-256 of the nonce this browser minted for the bridge it is starting
   * (see `mintBrowserNonce`). The login home passes it into the exchange so
   * the handoff completes only here.
   */
  nonceHash?: string
  /**
   * The product app sending the browser to the login home itself (the app
   * switcher). If the login home has no session of its own, it asks this app
   * to vouch for the browser; see `buildHomeBridgeUrl`.
   */
  fromApp?: string
}

/** Params the redirect/bridge flow owns; never forwarded verbatim. */
const OWNED_PARAMS = new Set([
  'session_id',
  'returnUrl',
  'return_to',
  'reason',
  'nonce_hash',
  'from_app',
])

/** Build an absolute URL on the login home for the given auth surface. */
export function buildLoginHomeUrl(
  mode: 'login' | 'register' | 'logout',
  options: LoginHomeUrlOptions = {}
): string {
  const url = new URL(`/${mode}`, getLoginHomeUrl())
  if (options.forwardParams) {
    options.forwardParams.forEach((value, key) => {
      if (!OWNED_PARAMS.has(key)) {
        url.searchParams.append(key, value)
      }
    })
  }
  if (options.returnTo) {
    url.searchParams.set('return_to', options.returnTo)
  }
  if (options.reason) {
    url.searchParams.set('reason', options.reason)
  }
  if (options.nonceHash) {
    url.searchParams.set('nonce_hash', options.nonceHash)
  }
  if (options.fromApp) {
    url.searchParams.set('from_app', options.fromApp)
  }
  return url.toString()
}

const NONCE_HASH_PATTERN = /^[0-9a-f]{64}$/

/**
 * The login page of the product app a switch to the login home came from,
 * asking it for a handoff bound to the nonce the login home just minted. Null
 * when `fromApp` is not a product app.
 */
export function buildHomeBridgeUrl(
  fromApp: string,
  nonceHash: string,
  path?: string | null
): string | null {
  if (!Object.hasOwn(APP_CONFIGS, fromApp) || fromApp === LOGIN_HOME_APP) {
    return null
  }
  const url = new URL('/login', APP_CONFIGS[fromApp].url)
  url.searchParams.set('return_to', buildReturnTo(LOGIN_HOME_APP, path))
  url.searchParams.set('nonce_hash', nonceHash)
  return url.toString()
}

/** A request built by `buildHomeBridgeUrl`, or null for any other visit. */
export function parseHomeBridgeRequest(
  params: URLSearchParams
): { path: string | null; nonceHash: string } | null {
  const nonceHash = params.get('nonce_hash')
  const destination = parseReturnTo(params.get('return_to'))
  if (
    !nonceHash ||
    !NONCE_HASH_PATTERN.test(nonceHash) ||
    destination?.app !== LOGIN_HOME_APP
  ) {
    return null
  }
  return { path: destination.path, nonceHash }
}
