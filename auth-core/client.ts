import {
  checkPasswordStrength,
  client,
  completeSsoAuth,
  createUserApiKey,
  deleteUserPasskey,
  forgotPassword,
  generateSsoToken,
  getAuthProviders,
  getCurrentAuthUser,
  getInvitationPreview,
  getMfaOptions,
  getMfaStatus,
  getPasskeyLoginOptions,
  getPasskeyReauthOptions,
  getPasskeyRegistrationOptions,
  getPasswordPolicy,
  listUserApiKeys,
  listUserPasskeys,
  loginUser,
  logoutUser,
  refreshAuthSession,
  regenerateMfaRecoveryCodes,
  registerUser,
  resendVerificationEmail,
  resetPassword,
  revokeUserApiKey,
  ssoTokenExchange,
  validateResetToken,
  verifyEmail,
  verifyMfa,
  verifyPasskeyLogin,
  verifyPasskeyRegistration,
} from '@robosystems/client'
import * as sdkClientsModule from '@robosystems/client/clients'
import {
  ApiError,
  isSessionRejection,
  isTransientError,
  unwrapSdk,
} from '../lib/sdk-errors'
import { getRefreshToken, getToken, getValidToken } from './token-storage'
import type {
  APIKey,
  AuthProviders,
  AuthResponse,
  AuthUser,
  CreateAPIKeyRequest,
  PasskeyEnrollmentResult,
  SDKApiKeyResponse,
  SDKApiKeysListResponse,
  SDKAuthResponse,
  SDKCurrentUserResponse,
  SDKSsoExchangeResponse,
  SSOTokenResponse,
} from './types'

// Global config hook for the clients package's lazy default singleton
// (`import { clients } from '@robosystems/client/clients'`). We must
// set this BEFORE the singleton is first accessed — the singleton reads the
// token at construction time and never re-reads it. Without this, the
// GraphQL client inside LedgerClient/InvestorClient has no credentials and
// every resolver call returns UNAUTHENTICATED.
//
// Statically imported: the `@robosystems/client >=0.3.2` peer range
// guarantees the clients surface (the root barrel imports it statically
// too), and `require()` does not exist in this package's compiled ESM.
// A missing *export* still falls through to a no-op, which just means the
// extensions singleton is unconfigured but the core REST auth path works.
const setSDKClientConfig: any =
  (sdkClientsModule as { setSDKClientConfig?: unknown }).setSDKClientConfig ??
  null

// Configuration constants
const CACHE_TTL_MS = 30 * 1000 // 30 seconds - optimized for performance
const ERROR_CACHE_TTL_MS = 5 * 1000 // 5 seconds - allow reasonable retry delay

/**
 * Identifies which product app an auth request originates from, for email
 * branding. Under centralized login every interactive auth request comes
 * from the login home, so Referer-based detection on the backend collapses
 * to one app — the originating app (from `return_to`) rides this header
 * instead.
 */
const APP_SOURCE_HEADER = 'X-App-Source'

/**
 * Marks the shared SDK client as already wrapped. Every auth client instance
 * configures the *global* SDK client; wrapping its methods once per instance
 * would stack a layer per construction (per render in a careless caller).
 */
const AUTH_WRAPPED = Symbol.for('@robosystems/core:auth-wrapped')

export { isSessionRejection, isTransientError }

const appSourceHeaders = (
  appSource: string | undefined
): Record<string, string> | undefined =>
  appSource ? { [APP_SOURCE_HEADER]: appSource } : undefined

/**
 * For the email endpoints (forgot password, resend verification): the
 * failures worth telling the user about. Null for a refusal the caller
 * reports as "sent".
 *
 * Forgot password is unauthenticated and must not reveal whether the address
 * has an account, so it surfaces only what says nothing about the account:
 * rate limiting and a request that never arrived. A 5xx is not surfaced —
 * only the existing-account path does work that can fail. Resend requires a
 * session, so it can also report an outage and an expired session.
 */
const deliveryFailure = (
  error: unknown,
  { authenticated }: { authenticated: boolean }
): string | null => {
  if (!(error instanceof ApiError)) {
    return authenticated ? 'Failed to send email. Please try again.' : null
  }
  if (error.status === 429) {
    return 'Too many requests. Please wait a few minutes and try again.'
  }
  if (error.isNetworkError) {
    return 'Unable to reach the server. Check your connection and try again.'
  }
  if (!authenticated) return null
  if (error.status === 401) {
    return 'Your session has expired. Please sign in again.'
  }
  if (error.status >= 500) {
    return 'The server ran into a problem. Please try again in a moment.'
  }
  return null
}

// Custom error class for token expiry
export class TokenExpiredError extends Error {
  constructor(message: string = 'Token expired') {
    super(message)
    this.name = 'TokenExpiredError'
  }
}

export class RoboSystemsAuthClient {
  private client: typeof client
  private authCheckPromise: Promise<AuthUser> | null = null
  private lastAuthCheck: { timestamp: number; result: AuthUser | null } | null =
    null
  private lastError: { timestamp: number; error: Error } | null = null
  private refreshRetryCount = 0
  private readonly MAX_REFRESH_RETRIES = 3
  private readonly INITIAL_RETRY_DELAY = 1000 // 1 second

  constructor(baseUrl: string) {
    // Configure the SDK client with the provided base URL and credentials
    this.client = client

    // Configure client with JWT authentication
    this.configureClientWithAuth(baseUrl)
  }

  /**
   * Configure the client with JWT authentication for all requests
   */
  private configureClientWithAuth(baseUrl: string): void {
    // Get JWT token for authorization with auto-refresh
    const getAuthToken = async () => {
      const { getValidToken } = await import('./token-storage')
      return await getValidToken() // This will auto-refresh if needed
    }

    // Set base configuration
    this.client.setConfig({
      baseUrl: baseUrl.replace(/\/$/, ''), // Remove trailing slash
      credentials: 'include', // Essential for cookie-based authentication
      headers: {},
    })

    // Wire the SDK extensions singleton to pull a fresh JWT on every
    // GraphQL request. The `extensions` singleton at
    // `@robosystems/client/clients` lazy-builds on first access; if we
    // seeded a static `token` it would get captured there and go stale the
    // moment the JWT rotates (~every 30 min). Instead we register a
    // `tokenProvider` callback that reads the latest token from storage on
    // each request, so refresh flows through without any cache clearing.
    //
    // On the REST side this isn't necessary because the main SDK client's
    // methods are wrapped below to inject `Authorization: Bearer` per-call
    // — this block is only about the GraphQL read path that runs inside
    // LedgerClient / InvestorClient / ReportClient via graphql-request.
    if (setSDKClientConfig && typeof window !== 'undefined') {
      try {
        // token-storage is imported statically (its functions are all
        // window-guarded, so it is server-safe); `require()` is not
        // available in this package's compiled ESM output.
        setSDKClientConfig({
          baseUrl: baseUrl.replace(/\/$/, ''),
          // Priming `token` with the current storage value isn't required
          // since the provider always wins, but it gives the singleton a
          // sensible initial value before the first async refresh.
          token: getToken() ?? undefined,
          // Async provider — `getValidToken` auto-refreshes expired tokens
          // against the backend before returning. Every GraphQL request
          // consults this callback, so a token rotation between requests
          // is picked up automatically.
          tokenProvider: async () => {
            try {
              return await getValidToken()
            } catch {
              // If refresh fails (offline, backend down, token-storage
              // corrupted) let the request go out unauthenticated; the
              // backend's 401 will trigger the normal session-expired
              // handling instead of crashing the request at middleware.
              return null
            }
          },
        })
      } catch (err) {
        console.warn('[AuthClient] Failed to seed SDK extensions config:', err)
      }
    }

    // Wrap the client methods to add the JWT to every request — once per
    // SDK client, however many auth clients are constructed.
    const sdkClient = this.client as typeof client & {
      [AUTH_WRAPPED]?: boolean
    }
    if (sdkClient[AUTH_WRAPPED]) return
    sdkClient[AUTH_WRAPPED] = true

    // Errors are not handled here: the SDK resolves `{ error }` on HTTP
    // failures rather than throwing, so each caller unwraps its own result
    // (`unwrapSdk`) and decides what a given status means.
    const withAuthHeader = (originalMethod: Function | undefined): any => {
      if (!originalMethod) return undefined

      return async (options: any) => {
        const authToken = await getAuthToken()
        const headers: any = { ...options.headers }
        if (authToken) {
          headers['Authorization'] = `Bearer ${authToken}`
        }
        return originalMethod({ ...options, headers })
      }
    }

    this.client.get = withAuthHeader(this.client.get?.bind(this.client))
    this.client.post = withAuthHeader(this.client.post?.bind(this.client))
    this.client.put = withAuthHeader(this.client.put?.bind(this.client))
    this.client.patch = withAuthHeader(this.client.patch?.bind(this.client))
    this.client.delete = withAuthHeader(this.client.delete?.bind(this.client))
  }

  /**
   * Push the latest auth token into the SDK extensions global config.
   *
   * Called from every auth success path (`login` / `register` / SSO
   * token exchange / verify-email) so the SDK extensions singleton
   * stays in sync with the current credential.
   *
   * The GraphQL read path already has refresh via `tokenProvider`
   * (wired in `configureClientWithAuth`) and does not depend on this
   * static field. But the SDK's React hooks (`useQuery`, `useOperation`,
   * `useStreamingQuery`, …) still read `getSDKClientConfig().token`
   * via `extractTokenFromSDKClient` to seed their inner `QueryClient`
   * / `OperationClient` instances. Keeping the static field updated
   * after every auth success keeps those hook-owned clients
   * authenticated across login/register/SSO transitions.
   *
   * No-op when the SDK extensions module isn't installed.
   */
  private syncClientConfigToken(token: string): void {
    if (!setSDKClientConfig) return
    setSDKClientConfig({
      baseUrl: this.client.getConfig().baseUrl,
      token,
    })
  }

  async login(email: string, password: string): Promise<AuthResponse> {
    const response = await loginUser({
      client: this.client,
      body: { email, password },
    })

    return this.finalizeAuthResponse(unwrapSdk(response))
  }

  /**
   * Validate an auth-shaped SDK response, store the session token when one
   * is present, and map to the public shape. Shared by every entrance that
   * can mint a session: password login, MFA verify, passwordless login,
   * and forced-enrollment completion.
   *
   * An MFA-step response (`status` of `mfa_required` /
   * `mfa_enrollment_required`) carries no token — `success` is false and
   * `mfaToken` authorizes the next step. Pre-MFA backends send no `status`
   * at all, which reads as authenticated.
   */
  private async finalizeAuthResponse(data: unknown): Promise<AuthResponse> {
    const sdkResponse = this.validateSDKAuthResponse(data)
    const status = sdkResponse.status
    const authenticated = !status || status === 'authenticated'

    // Store JWT token with expiry information if present in response
    if (sdkResponse.token) {
      const { storeToken } = await import('./token-storage')
      storeToken(
        sdkResponse.token,
        sdkResponse.expires_in || 1800,
        sdkResponse.refresh_threshold || 300
      )

      // Keep the SDK extensions singleton's static `token` field in
      // sync. The GraphQL read path refreshes via `tokenProvider`
      // independently, but the React hooks surface still reads the
      // static field at hook-init time — see `syncClientConfigToken`
      // for the full rationale.
      this.syncClientConfigToken(sdkResponse.token)
    }

    return {
      user: sdkResponse.user,
      success: authenticated,
      status,
      mfaToken: sdkResponse.mfa_token ?? undefined,
      message: sdkResponse.message,
      token: sdkResponse.token,
      expires_in: sdkResponse.expires_in ?? undefined,
      refresh_threshold: sdkResponse.refresh_threshold ?? undefined,
    }
  }

  async register(
    email: string,
    password: string,
    name?: string,
    captchaToken?: string,
    inviteToken?: string,
    options?: { appSource?: string }
  ): Promise<AuthResponse> {
    const response = await registerUser({
      client: this.client,
      body: {
        email,
        password,
        name: name || '',
        captcha_token: captchaToken || undefined,
        invite_token: inviteToken || undefined,
      },
      headers: appSourceHeaders(options?.appSource),
    })

    const sdkResponse = this.validateSDKAuthResponse(unwrapSdk(response))

    // Store JWT token with expiry information if present in response
    if (sdkResponse.token) {
      const { storeToken } = await import('./token-storage')
      storeToken(
        sdkResponse.token,
        sdkResponse.expires_in || 1800,
        sdkResponse.refresh_threshold || 300
      )

      // Keep the SDK extensions singleton's static `token` field in
      // sync. The GraphQL read path refreshes via `tokenProvider`
      // independently, but the React hooks surface still reads the
      // static field at hook-init time — see `syncClientConfigToken`
      // for the full rationale.
      this.syncClientConfigToken(sdkResponse.token)
    }

    return {
      user: sdkResponse.user,
      success: true,
      message: sdkResponse.message,
      token: sdkResponse.token,
      expires_in: sdkResponse.expires_in ?? undefined,
      refresh_threshold: sdkResponse.refresh_threshold ?? undefined,
    }
  }

  async logout(): Promise<void> {
    try {
      // Add timeout to prevent hanging
      const logoutPromise = logoutUser({
        client: this.client,
      })

      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(
          () => reject(new Error('Logout timeout after 10 seconds')),
          10000
        )
      })

      await Promise.race([logoutPromise, timeoutPromise])
    } catch {
      // Don't throw - continue with local cleanup even if backend fails
    }

    // Clear stored JWT token
    const { clearToken } = await import('./token-storage')
    clearToken()

    // Verify logout by checking current user session
    try {
      // Clear any cached auth state to force fresh API call
      this.clearAuthCache()

      // Try to get current user - this should fail if logout worked
      await this.getCurrentUser()
    } catch {
      // This is expected - getCurrentUser should throw an error after logout
    }
  }

  async getCurrentUser(): Promise<AuthUser> {
    // Return cached result if fresh
    if (
      this.lastAuthCheck &&
      Date.now() - this.lastAuthCheck.timestamp < CACHE_TTL_MS
    ) {
      if (this.lastAuthCheck.result) {
        return this.lastAuthCheck.result
      }
    }

    // Return cached error if fresh
    if (
      this.lastError &&
      Date.now() - this.lastError.timestamp < ERROR_CACHE_TTL_MS
    ) {
      throw this.lastError.error
    }

    // If request already in progress, wait for it
    if (this.authCheckPromise) {
      return await this.authCheckPromise
    }

    // Create new auth check promise
    this.authCheckPromise = this.performAuthCheck()

    try {
      const result = await this.authCheckPromise
      // Clear any previous error on success
      this.lastError = null
      return result
    } catch (error) {
      // Don't cache 403 errors - they indicate a permanent state change
      const is403 =
        (error as any)?.status === 403 ||
        (error as any)?.response?.status === 403

      if (!is403) {
        // Cache non-403 errors for consistent responses
        this.lastError = {
          timestamp: Date.now(),
          error: error instanceof Error ? error : new Error(String(error)),
        }
      } else {
        // Clear cached error for 403s to force fresh checks
        this.lastError = null
      }

      throw error
    } finally {
      this.authCheckPromise = null
    }
  }

  private async performAuthCheck(): Promise<AuthUser> {
    try {
      const response = await getCurrentAuthUser({
        client: this.client,
      })

      const data = this.validateSDKCurrentUserResponse(unwrapSdk(response))
      const user = data.user

      this.lastAuthCheck = { timestamp: Date.now(), result: user }
      return user
    } catch (error) {
      this.lastAuthCheck = { timestamp: Date.now(), result: null }
      // Error caching is handled in getCurrentUser()
      throw error
    }
  }

  async refreshSession(): Promise<AuthResponse> {
    const sentToken = getRefreshToken()
    let responseData: unknown
    try {
      responseData = await this.refreshSessionWithRetry()
    } catch (error) {
      // Tabs of one app share the stored token. When another tab renewed it
      // first, this refusal is for the token it replaced: adopt the renewed
      // one instead of ending the session.
      const currentToken = getRefreshToken()
      if (
        !isTransientError(error) &&
        currentToken !== null &&
        currentToken !== sentToken
      ) {
        this.clearAuthCache()
        const user = await this.getCurrentUser()
        return { user, success: true, token: currentToken }
      }
      throw error
    }

    const sdkResponse = this.validateSDKAuthResponse(responseData)

    // Store new JWT token with expiry information if present in response
    if (sdkResponse.token) {
      const { storeToken } = await import('./token-storage')
      storeToken(
        sdkResponse.token,
        sdkResponse.expires_in || 1800,
        sdkResponse.refresh_threshold || 300
      )

      // Keep the SDK extensions singleton's static `token` field in
      // sync. The GraphQL read path refreshes via `tokenProvider`
      // independently, but the React hooks surface still reads the
      // static field at hook-init time — see `syncClientConfigToken`
      // for the full rationale.
      this.syncClientConfigToken(sdkResponse.token)
    }

    // Reset retry count on success
    this.refreshRetryCount = 0

    return {
      user: sdkResponse.user,
      success: true,
      message: sdkResponse.message,
      token: sdkResponse.token,
      expires_in: sdkResponse.expires_in ?? undefined,
      refresh_threshold: sdkResponse.refresh_threshold ?? undefined,
    }
  }

  /**
   * Refresh session with exponential backoff retry logic.
   *
   * The request presents the stored token even when it has just expired:
   * the API renews a recently-expired token within its grace window, and
   * the data-call path deliberately stops sending it at expiry. A refusal
   * (401/403) is final; only network errors, 429 and 5xx are retried.
   */
  private async refreshSessionWithRetry(): Promise<unknown> {
    let lastError: Error | null = null

    for (let attempt = 0; attempt <= this.MAX_REFRESH_RETRIES; attempt++) {
      try {
        const refreshToken = getRefreshToken()
        const response = await refreshAuthSession({
          client: this.client,
          headers: refreshToken
            ? { Authorization: `Bearer ${refreshToken}` }
            : undefined,
        })

        return unwrapSdk(response)
      } catch (error) {
        lastError = error as Error

        if (!isTransientError(error)) {
          break
        }

        // If this is the last attempt, throw the error
        if (attempt === this.MAX_REFRESH_RETRIES) {
          break
        }

        // Calculate delay with exponential backoff
        const delay = this.INITIAL_RETRY_DELAY * Math.pow(2, attempt)

        // Add jitter to prevent thundering herd
        const jitter = Math.random() * 0.3 * delay
        const totalDelay = delay + jitter

        console.warn(
          `Session refresh attempt ${attempt + 1} failed, retrying in ${Math.round(
            totalDelay
          )}ms...`
        )

        // Wait before retrying
        await new Promise((resolve) => setTimeout(resolve, totalDelay))
      }
    }

    // All attempts failed - throw the last error
    throw lastError || new Error('Failed to refresh session after all retries')
  }

  async createAPIKey(request: CreateAPIKeyRequest): Promise<APIKey> {
    const response = await createUserApiKey({
      client: this.client,
      body: {
        name: request.name,
        description: request.permissions.join(', '), // Map permissions to description for now
      },
    })

    const sdkResponse = unwrapSdk(response) as unknown as SDKApiKeyResponse
    return {
      id: sdkResponse.api_key.id,
      name: sdkResponse.api_key.name,
      key: sdkResponse.key,
      permissions: request.permissions,
      graphId: request.graphId,
      createdAt: sdkResponse.api_key.created_at,
      isActive: sdkResponse.api_key.is_active,
      lastUsedAt: sdkResponse.api_key.last_used_at ?? undefined,
      expiresAt: request.expiresAt,
    }
  }

  async getAPIKeys(): Promise<APIKey[]> {
    const response = await listUserApiKeys({
      client: this.client,
    })

    const sdkResponse = unwrapSdk(response) as unknown as SDKApiKeysListResponse
    return sdkResponse.api_keys.map((apiKey) => ({
      id: apiKey.id,
      name: apiKey.name,
      key: apiKey.prefix + '...', // Only prefix is available in list
      permissions: [], // Not available in the SDK response
      createdAt: apiKey.created_at,
      isActive: apiKey.is_active,
      lastUsedAt: apiKey.last_used_at ?? undefined,
    }))
  }

  async revokeAPIKey(keyId: string): Promise<void> {
    unwrapSdk(
      await revokeUserApiKey({
        client: this.client,
        path: { api_key_id: keyId },
      })
    )
  }

  async generateSSOToken(): Promise<SSOTokenResponse> {
    const response = await generateSsoToken({
      client: this.client,
    })

    return unwrapSdk(response) as unknown as SSOTokenResponse
  }

  async ssoExchange(
    token: string,
    targetApp: string,
    browserNonceHash?: string
  ): Promise<{ session_id: string }> {
    const response = await ssoTokenExchange({
      client: this.client,
      body: {
        token,
        target_app: targetApp,
        ...(browserNonceHash ? { browser_nonce_hash: browserNonceHash } : {}),
      },
    })

    const data = unwrapSdk(response) as unknown as SDKSsoExchangeResponse
    return {
      session_id: data.session_id,
    }
  }

  async ssoComplete(
    sessionId: string,
    browserNonce?: string
  ): Promise<AuthResponse> {
    const response = await completeSsoAuth({
      client: this.client,
      body: {
        session_id: sessionId,
        ...(browserNonce ? { browser_nonce: browserNonce } : {}),
      },
    })

    const sdkResponse = this.validateSDKAuthResponse(unwrapSdk(response))

    // Store JWT token with expiry information if present in response
    if (sdkResponse.token) {
      const { storeToken } = await import('./token-storage')
      storeToken(
        sdkResponse.token,
        sdkResponse.expires_in || 1800,
        sdkResponse.refresh_threshold || 300
      )

      // Keep the SDK extensions singleton's static `token` field in
      // sync. The GraphQL read path refreshes via `tokenProvider`
      // independently, but the React hooks surface still reads the
      // static field at hook-init time — see `syncClientConfigToken`
      // for the full rationale.
      this.syncClientConfigToken(sdkResponse.token)
    }

    return {
      user: sdkResponse.user,
      success: true,
      message: sdkResponse.message,
      token: sdkResponse.token,
      expires_in: sdkResponse.expires_in ?? undefined,
      refresh_threshold: sdkResponse.refresh_threshold ?? undefined,
    }
  }

  async checkAuthentication(): Promise<AuthUser | null> {
    try {
      return await this.getCurrentUser()
    } catch {
      return null
    }
  }

  /**
   * Fetch the deployment's auth posture (which sign-in methods to render).
   *
   * A rendering hint, not a security boundary — the backend enforces every
   * flag regardless of what the page shows. Any failure returns null and
   * the caller renders the default password posture.
   */
  async getAuthProviders(): Promise<AuthProviders | null> {
    try {
      const response = await getAuthProviders({ client: this.client })
      const data = response.data as AuthProviders | undefined
      if (!data || typeof data.password_auth !== 'boolean') {
        return null
      }
      return data
    } catch {
      return null
    }
  }

  // ---- Passkey MFA -------------------------------------------------------
  // WebAuthn options and credential payloads are opaque JSON between the
  // backend RP library and the browser's navigator.credentials — core
  // carries them verbatim and never imports a WebAuthn library. Methods
  // that can mint a session route through finalizeAuthResponse so token
  // storage stays in one place.

  /** Second-factor step: exchange an mfa_required token for assertion options. */
  async getMfaOptions(mfaToken: string): Promise<Record<string, unknown>> {
    const response = await getMfaOptions({
      client: this.client,
      body: { mfa_token: mfaToken },
    })
    return (unwrapSdk(response) as { options: Record<string, unknown> }).options
  }

  /** Second-factor step: complete with an assertion or a recovery code. */
  async verifyMfa(
    mfaToken: string,
    input: { assertion?: Record<string, unknown>; recoveryCode?: string }
  ): Promise<AuthResponse> {
    const response = await verifyMfa({
      client: this.client,
      body: {
        mfa_token: mfaToken,
        assertion: input.assertion,
        recovery_code: input.recoveryCode,
      },
    })
    return this.finalizeAuthResponse(unwrapSdk(response))
  }

  /** Passwordless login: usernameless assertion options. */
  async getPasskeyLoginOptions(): Promise<Record<string, unknown>> {
    const response = await getPasskeyLoginOptions({ client: this.client })
    return (unwrapSdk(response) as { options: Record<string, unknown> }).options
  }

  /** Passwordless login: assertion → session. */
  async completePasskeyLogin(
    assertion: Record<string, unknown>
  ): Promise<AuthResponse> {
    const response = await verifyPasskeyLogin({
      client: this.client,
      body: { assertion },
    })
    return this.finalizeAuthResponse(unwrapSdk(response))
  }

  /**
   * Begin enrollment. The settings lane must carry a fresh re-auth proof —
   * `password`, or a reauth-ceremony `assertion` when adding a passkey
   * beside an existing one; a session alone is refused by the backend. The
   * forced-enrollment lane passes only the `mfaToken` from an
   * `mfa_enrollment_required` login, which is its own freshness proof.
   */
  async getPasskeyRegistrationOptions(proof?: {
    mfaToken?: string
    password?: string
    assertion?: Record<string, unknown>
  }): Promise<Record<string, unknown>> {
    const response = await getPasskeyRegistrationOptions({
      client: this.client,
      body: {
        mfa_token: proof?.mfaToken,
        password: proof?.password,
        assertion: proof?.assertion,
      },
    })
    return (unwrapSdk(response) as { options: Record<string, unknown> }).options
  }

  /**
   * Finish enrollment. First passkey returns recovery codes (once); in the
   * forced-enrollment lane the result carries the completed login and the
   * session token is stored.
   */
  async completePasskeyEnrollment(
    credential: Record<string, unknown>,
    options?: { name?: string; mfaToken?: string }
  ): Promise<PasskeyEnrollmentResult> {
    const response = await verifyPasskeyRegistration({
      client: this.client,
      body: {
        credential,
        name: options?.name,
        mfa_token: options?.mfaToken,
      },
    })
    const data = unwrapSdk(response) as {
      passkey: Record<string, unknown>
      recovery_codes?: string[] | null
      auth?: Record<string, unknown> | null
    }
    let auth: AuthResponse | undefined
    if (data.auth) {
      auth = await this.finalizeAuthResponse(data.auth)
    }
    return {
      passkey: data.passkey,
      recoveryCodes: data.recovery_codes ?? undefined,
      auth,
    }
  }

  /** Enrolled passkeys for the settings surface. */
  async listPasskeys(): Promise<Record<string, unknown>[]> {
    const response = await listUserPasskeys({ client: this.client })
    return (
      (unwrapSdk(response) as { passkeys: Record<string, unknown>[] })
        ?.passkeys ?? []
    )
  }

  /** Fresh-assertion options for destructive lifecycle actions. */
  async getPasskeyReauthOptions(): Promise<Record<string, unknown>> {
    const response = await getPasskeyReauthOptions({ client: this.client })
    return (unwrapSdk(response) as { options: Record<string, unknown> }).options
  }

  /** Remove a passkey; exactly one re-auth proof must be supplied. */
  async deletePasskey(
    passkeyId: string,
    proof: { password?: string; assertion?: Record<string, unknown> }
  ): Promise<void> {
    unwrapSdk(
      await deleteUserPasskey({
        client: this.client,
        path: { passkey_id: passkeyId },
        body: { password: proof.password, assertion: proof.assertion },
      })
    )
  }

  /** MFA posture for the settings surface; null on any failure. */
  async getMfaStatus(): Promise<{
    passkeyCount: number
    recoveryCodesRemaining: number
    enforcementApplies: boolean
  } | null> {
    try {
      const response = await getMfaStatus({ client: this.client })
      const data = response.data as
        | {
            passkey_count: number
            recovery_codes_remaining: number
            enforcement_applies: boolean
          }
        | undefined
      if (!data || typeof data.passkey_count !== 'number') {
        return null
      }
      return {
        passkeyCount: data.passkey_count,
        recoveryCodesRemaining: data.recovery_codes_remaining,
        enforcementApplies: data.enforcement_applies,
      }
    } catch {
      return null
    }
  }

  /** Replace the recovery-code set; codes are shown exactly once. */
  async regenerateRecoveryCodes(proof: {
    password?: string
    assertion?: Record<string, unknown>
  }): Promise<string[]> {
    const response = await regenerateMfaRecoveryCodes({
      client: this.client,
      body: { password: proof.password, assertion: proof.assertion },
    })
    return (unwrapSdk(response) as { codes: string[] }).codes
  }

  // Clear request deduplication cache (useful after login/logout)
  clearAuthCache(): void {
    this.lastAuthCheck = null
    this.lastError = null
    this.authCheckPromise = null
  }

  /**
   * Send password reset email
   */
  async forgotPassword(
    email: string,
    options?: { appSource?: string }
  ): Promise<{ success: boolean; message?: string }> {
    try {
      const response = await forgotPassword({
        client: this.client,
        body: { email } as any,
        headers: appSourceHeaders(options?.appSource),
      })
      unwrapSdk(response)
    } catch (error) {
      const failure = deliveryFailure(error, { authenticated: false })
      if (failure) {
        console.error('Forgot password error:', error)
        return { success: false, message: failure }
      }
    }

    // Any other outcome reads as sent: whether the address has an account
    // must not be observable from this form.
    return {
      success: true,
      message: 'Password reset email sent if the account exists',
    }
  }

  /**
   * Reset password using token
   */
  async resetPassword(
    token: string,
    newPassword: string
  ): Promise<{ success: boolean; message?: string }> {
    try {
      const response = await resetPassword({
        client: this.client,
        body: {
          token,
          new_password: newPassword,
        },
      })

      // Check for error responses (4xx/5xx)
      if (response.error) {
        const errorData = response.error as any
        return {
          success: false,
          message: errorData?.detail || 'Failed to reset password',
        }
      }

      // Handle the auth response if login is automatic after reset
      const data = response.data as any
      if (
        data?.token &&
        typeof data.token === 'string' &&
        data.token.length > 0
      ) {
        const { storeToken } = await import('./token-storage')
        storeToken(data.token)
      }

      return {
        success: true,
        message: 'Password reset successfully',
      }
    } catch (error) {
      console.error('Reset password error:', error)
      return {
        success: false,
        message: 'Failed to reset password',
      }
    }
  }

  /**
   * Validate password reset token
   */
  async validateResetToken(token: string): Promise<{
    valid: boolean
    email?: string
    message?: string
  }> {
    try {
      const response = await validateResetToken({
        client: this.client,
        query: { token },
      })

      const data = unwrapSdk(response) as any
      return {
        valid: data?.valid === true,
        email: data?.email,
        message: data?.message,
      }
    } catch (error) {
      console.error('Validate reset token error:', error)
      return {
        valid: false,
        message: 'Invalid or expired reset token',
      }
    }
  }

  /**
   * Verify email with token
   */
  async verifyEmail(token: string): Promise<{
    success: boolean
    message?: string
    user?: AuthUser
  }> {
    try {
      const response = await verifyEmail({
        client: this.client,
        body: { token } as any,
      })

      // Check for error responses (4xx/5xx)
      if (response.error) {
        const errorData = response.error as any
        return {
          success: false,
          message: errorData?.detail || 'Failed to verify email',
        }
      }

      const data = response.data as any

      // Handle the auth response if login is automatic after verification
      if (
        data?.token &&
        typeof data.token === 'string' &&
        data.token.length > 0
      ) {
        const { storeToken } = await import('./token-storage')
        storeToken(data.token)
      }

      return {
        success: true,
        message: 'Email verified successfully',
        user: data?.user,
      }
    } catch (error) {
      console.error('Verify email error:', error)
      return {
        success: false,
        message: 'Failed to verify email',
      }
    }
  }

  /**
   * Resend verification email
   */
  async resendVerificationEmail(
    email: string,
    options?: { appSource?: string }
  ): Promise<{
    success: boolean
    message?: string
  }> {
    try {
      const response = await (resendVerificationEmail as any)({
        client: this.client,
        body: { email },
        headers: appSourceHeaders(options?.appSource),
      })
      unwrapSdk(response)
    } catch (error) {
      const failure = deliveryFailure(error, { authenticated: true })
      if (failure) {
        console.error('Resend verification email error:', error)
        return { success: false, message: failure }
      }
    }

    // Any other refusal (e.g. already verified) reads as sent.
    return {
      success: true,
      message: 'Verification email sent if the account exists',
    }
  }

  /**
   * Get password policy requirements
   */
  async getPasswordPolicy(): Promise<{
    minLength: number
    requireUppercase: boolean
    requireLowercase: boolean
    requireNumbers: boolean
    requireSpecial: boolean
    specialCharacters: string
  }> {
    try {
      const response = await getPasswordPolicy({
        client: this.client,
      })

      const data = unwrapSdk(response) as any
      return {
        minLength: data?.min_length || 8,
        requireUppercase: data?.require_uppercase || false,
        requireLowercase: data?.require_lowercase || false,
        requireNumbers: data?.require_numbers || false,
        requireSpecial: data?.require_special || false,
        specialCharacters:
          data?.special_characters || '!@#$%^&*()_+-=[]{}|;:,.<>?',
      }
    } catch (error) {
      console.error('Get password policy error:', error)
      // Return default policy
      return {
        minLength: 8,
        requireUppercase: true,
        requireLowercase: true,
        requireNumbers: true,
        requireSpecial: true,
        specialCharacters: '!@#$%^&*()_+-=[]{}|;:,.<>?',
      }
    }
  }

  /**
   * Check password strength
   */
  /**
   * Look up an organization invitation by its token.
   *
   * Unauthenticated by design — the token is the credential, and the sign-up
   * page has to render who invited you before an account exists. Returns null
   * for a token that is unknown, revoked, expired, or already accepted, so the
   * caller can fall back to ordinary registration rather than dead-ending.
   */
  async getInvitation(token: string): Promise<{
    org_name: string
    email: string
    role: string
    expires_at: string
  } | null> {
    try {
      const response = await getInvitationPreview({
        client: this.client,
        path: { token },
      })

      if (response.error || !response.data) {
        return null
      }

      const data = response.data as {
        org_name: string
        email: string
        role: string
        expires_at: string
      }
      return data
    } catch {
      return null
    }
  }

  async checkPasswordStrength(
    password: string,
    email?: string
  ): Promise<{
    score: number
    strength: 'very-weak' | 'weak' | 'fair' | 'good' | 'strong'
    errors: string[]
    suggestions: string[]
    is_valid: boolean
  }> {
    try {
      const response = await checkPasswordStrength({
        client: this.client,
        body: { password, email } as any,
      })

      const data = unwrapSdk(response) as any
      return {
        score: data?.score || 0,
        strength: data?.strength || 'very-weak',
        errors: data?.errors || [],
        suggestions: data?.suggestions || [],
        is_valid: data?.is_valid || false,
      }
    } catch (error) {
      console.error('Check password strength error:', error)
      // Return basic strength calculation
      let score = 0
      if (password.length >= 8) score += 20
      if (password.length >= 12) score += 20
      if (/[a-z]/.test(password)) score += 20
      if (/[A-Z]/.test(password)) score += 20
      if (/[0-9]/.test(password)) score += 10
      if (/[^a-zA-Z0-9]/.test(password)) score += 10

      return {
        score,
        strength:
          score < 20
            ? 'very-weak'
            : score < 40
              ? 'weak'
              : score < 60
                ? 'fair'
                : score < 80
                  ? 'good'
                  : 'strong',
        errors: [],
        suggestions: [],
        is_valid: score >= 60,
      }
    }
  }

  /**
   * Validate and safely cast SDK response data
   */
  private normalizeUser(raw: any): AuthUser {
    return {
      id: raw.id,
      email: raw.email,
      name: raw.name,
      emailVerified: raw.email_verified ?? raw.emailVerified,
      createdAt: raw.createdAt ?? raw.created_at ?? '',
      updatedAt: raw.updatedAt ?? raw.updated_at ?? '',
    }
  }

  private validateSDKAuthResponse(data: unknown): SDKAuthResponse {
    if (!data || typeof data !== 'object') {
      throw new Error('Invalid SDK response: expected object')
    }

    const response = data as any
    if (!response.user || typeof response.user !== 'object') {
      throw new Error('Invalid SDK response: missing or invalid user')
    }

    const user = response.user
    if (!user.id || typeof user.id !== 'string') {
      throw new Error('Invalid SDK response: user missing required id')
    }
    if (!user.email || typeof user.email !== 'string') {
      throw new Error('Invalid SDK response: user missing required email')
    }

    response.user = this.normalizeUser(response.user)
    return response as SDKAuthResponse
  }

  private validateSDKCurrentUserResponse(
    data: unknown
  ): SDKCurrentUserResponse {
    if (!data || typeof data !== 'object') {
      throw new Error('Invalid SDK response: expected object')
    }

    const response = data as any

    // Check if the response is the user object directly (not nested under 'user' property)
    if (response.id && response.email) {
      return { user: this.normalizeUser(response) } as SDKCurrentUserResponse
    }

    // Check if it's nested under 'user' property
    if (!response.user || typeof response.user !== 'object') {
      throw new Error('Invalid SDK response: missing or invalid user')
    }
    response.user = this.normalizeUser(response.user)
    return response as SDKCurrentUserResponse
  }
}
