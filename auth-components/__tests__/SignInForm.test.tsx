import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoboSystemsAuthClient } from '../../auth-core/client'
import { useSSO } from '../../auth-core/sso'
import type { AuthUser } from '../../auth-core/types'
import {
  SignInForm,
  loginErrorMessage,
  mfaUnsupportedMessage,
} from '../SignInForm'

vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt, ...props }: any) => <img alt={alt} {...props} />,
}))

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
}))

const mockAuthClient = vi.hoisted(() => ({
  login: vi.fn(),
  register: vi.fn(),
}))

vi.mock('../../auth-core/client', () => ({
  RoboSystemsAuthClient: vi.fn(function () {
    return mockAuthClient
  }),
}))

const mockUseSSOInstance = vi.hoisted(() => ({
  checkSSOAuthentication: vi.fn(),
  handleSSOLogin: vi.fn(),
  generateSSOToken: vi.fn(),
  getSSORedirectUrl: vi.fn(),
}))

vi.mock('../../auth-core/sso', () => ({
  useSSO: vi.fn(() => mockUseSSOInstance),
}))

vi.mock('../../ui-components', () => ({
  Spinner: ({ size, fullScreen }: any) => (
    <div data-testid="spinner">
      Loading {size} {fullScreen && '(fullscreen)'}
    </div>
  ),
  AnimatedLogo: ({ animate, className }: any) => (
    <div
      data-testid="animated-logo"
      data-animate={animate}
      className={className}
    />
  ),
  LogoBadge: ({ animate, className }: any) => (
    <div
      data-testid="logo-badge"
      data-animate={animate}
      className={className}
    />
  ),
}))

const mockUseRouter = vi.mocked(useRouter)
const mockRoboSystemsAuthClient = vi.mocked(RoboSystemsAuthClient)
const mockUseSSOHook = vi.mocked(useSSO)

describe('SignInForm', () => {
  const mockUser: AuthUser = {
    id: 'user-123',
    email: 'test@example.com',
    name: 'Test User',
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  }

  const defaultProps = {
    apiUrl: 'https://api.example.com',
    enableSSO: true,
    onSuccess: vi.fn(),
    onRedirect: vi.fn(),
    redirectTo: '/dashboard',
  }

  beforeEach(() => {
    vi.clearAllMocks()

    mockUseRouter.mockReturnValue({
      push: vi.fn(),
      replace: vi.fn(),
      back: vi.fn(),
      forward: vi.fn(),
      refresh: vi.fn(),
    } as any)

    mockAuthClient.login.mockReset()
    mockAuthClient.register.mockReset()

    mockUseSSOInstance.checkSSOAuthentication.mockResolvedValue(null)
    mockUseSSOInstance.handleSSOLogin.mockResolvedValue(null)
    mockUseSSOInstance.generateSSOToken.mockReset()
    mockUseSSOInstance.getSSORedirectUrl.mockReset()

    mockRoboSystemsAuthClient.mockImplementation(function () {
      return mockAuthClient as any
    })
    mockUseSSOHook.mockReturnValue(mockUseSSOInstance as any)
  })

  describe('Initial Render', () => {
    it('should render sign-in form with all required fields', async () => {
      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.getByLabelText(/email/i)).toBeInTheDocument()
      })

      expect(screen.getByLabelText(/password/i)).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: /sign in/i })
      ).toBeInTheDocument()
      expect(screen.getByText(/don't have an account\?/i)).toBeInTheDocument()
    })

    it('should show SSO checking state initially when SSO is enabled', () => {
      render(<SignInForm {...defaultProps} />)

      const logo = screen.getByTestId('logo-badge')
      expect(logo).toBeInTheDocument()
      expect(logo).toHaveAttribute('data-animate', 'loop')
    })

    it('should not check SSO when disabled', async () => {
      render(<SignInForm {...defaultProps} enableSSO={false} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      expect(screen.getByLabelText(/email/i)).toBeInTheDocument()
    })
  })

  describe('Redirect notice', () => {
    const setSearch = (search: string) =>
      window.history.replaceState({}, '', `/login${search}`)

    afterEach(() => setSearch(''))

    it('explains why a password change sent the user back to sign in', async () => {
      setSearch('?reason=password_changed')

      render(<SignInForm {...defaultProps} enableSSO={false} />)

      expect(
        await screen.findByText(/password was updated.*sign in with your new/i)
      ).toBeInTheDocument()
    })

    it('explains an expired session', async () => {
      setSearch('?reason=session_expired')

      render(<SignInForm {...defaultProps} enableSSO={false} />)

      expect(
        await screen.findByText(/session expired.*sign in again/i)
      ).toBeInTheDocument()
    })

    it('shows nothing without a reason, and ignores an unknown one', async () => {
      render(<SignInForm {...defaultProps} enableSSO={false} />)
      await waitFor(() =>
        expect(screen.getByLabelText(/email/i)).toBeInTheDocument()
      )
      expect(screen.queryByText(/please sign in/i)).not.toBeInTheDocument()

      setSearch('?reason=not_a_real_reason')
      render(<SignInForm {...defaultProps} enableSSO={false} />)
      expect(screen.queryByText(/please sign in/i)).not.toBeInTheDocument()
    })

    it('yields to a login error rather than stacking two banners', async () => {
      setSearch('?reason=session_expired')
      mockAuthClient.login.mockRejectedValue({ status: 401 })

      render(<SignInForm {...defaultProps} enableSSO={false} />)

      await waitFor(() =>
        expect(screen.getByLabelText(/email/i)).toBeInTheDocument()
      )
      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'wrong' },
      })
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      expect(
        await screen.findByText('Invalid email or password')
      ).toBeInTheDocument()
      expect(screen.queryByText(/session expired/i)).not.toBeInTheDocument()
    })
  })

  describe('SSO Authentication', () => {
    it('should handle successful SSO authentication', async () => {
      mockUseSSOInstance.checkSSOAuthentication.mockResolvedValue(mockUser)
      const mockOnSuccess = vi.fn()

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)

      await waitFor(() => {
        expect(mockOnSuccess).toHaveBeenCalledWith(mockUser)
      })

      expect(mockUseSSOInstance.checkSSOAuthentication).toHaveBeenCalled()
    })

    it('should handle SSO authentication failure', async () => {
      mockUseSSOInstance.checkSSOAuthentication.mockResolvedValue(null)

      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
        expect(screen.getByLabelText(/email/i)).toBeInTheDocument()
      })

      expect(mockUseSSOInstance.checkSSOAuthentication).toHaveBeenCalled()
    })

    it('should handle SSO login from URL parameters', async () => {
      mockUseSSOInstance.handleSSOLogin.mockResolvedValue(mockUser)
      const mockOnSuccess = vi.fn()

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)

      await waitFor(() => {
        expect(mockOnSuccess).toHaveBeenCalledWith(mockUser)
      })

      expect(mockUseSSOInstance.handleSSOLogin).toHaveBeenCalled()
    })

    it('should redirect to default redirectTo when SSO login succeeds without returnUrl', async () => {
      // No returnUrl in URL params
      Object.defineProperty(window, 'location', {
        value: { ...window.location, search: '', href: '' },
        writable: true,
      })

      mockUseSSOInstance.handleSSOLogin.mockResolvedValue(mockUser)
      const mockOnSuccess = vi.fn()

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)

      await waitFor(() => {
        expect(mockOnSuccess).toHaveBeenCalledWith(mockUser)
      })

      expect(window.location.href).toBe('/dashboard')
    })

    it('should not redirect to default redirectTo when SSO login succeeds with returnUrl', async () => {
      // returnUrl present in URL params — handleSSOLogin handles that redirect
      Object.defineProperty(window, 'location', {
        value: {
          ...window.location,
          search: '?returnUrl=/custom-page',
          href: '',
        },
        writable: true,
      })

      mockUseSSOInstance.handleSSOLogin.mockResolvedValue(mockUser)
      const mockOnSuccess = vi.fn()

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)

      await waitFor(() => {
        expect(mockOnSuccess).toHaveBeenCalledWith(mockUser)
      })

      // Should NOT redirect to default /dashboard since returnUrl exists
      expect(window.location.href).not.toBe('/dashboard')
    })
  })

  describe('Form Submission', () => {
    it('should handle successful login', async () => {
      const mockOnSuccess = vi.fn()
      mockAuthClient.login.mockResolvedValue({
        user: mockUser,
        success: true,
        message: 'Login successful',
      })

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'password123' },
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      await waitFor(() => {
        expect(mockOnSuccess).toHaveBeenCalledWith(mockUser)
      })

      expect(mockAuthClient.login).toHaveBeenCalledWith(
        'test@example.com',
        'password123'
      )
    })

    it('should handle login error', async () => {
      mockAuthClient.login.mockRejectedValue(
        new Error('Invalid email or password')
      )

      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'wrongpassword' },
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      await waitFor(() => {
        expect(
          screen.getByText(/invalid email or password/i)
        ).toBeInTheDocument()
      })

      expect(mockAuthClient.login).toHaveBeenCalledWith(
        'test@example.com',
        'wrongpassword'
      )
    })

    it('should show loading state during submission', async () => {
      mockAuthClient.login.mockImplementation(
        () =>
          new Promise(() => {
            /* never resolves */
          })
      )

      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'password123' },
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /signing in/i })
        ).toBeDisabled()
      })
    })

    it('should validate required fields', async () => {
      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      expect(mockAuthClient.login).not.toHaveBeenCalled()
    })
  })

  describe('Form Validation', () => {
    it('should require email field', async () => {
      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'password123' },
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      expect(mockAuthClient.login).not.toHaveBeenCalled()
    })

    it('should require password field', async () => {
      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      expect(mockAuthClient.login).not.toHaveBeenCalled()
    })
  })

  describe('Redirect Handling', () => {
    it('should use onRedirect when sign-up link is clicked', async () => {
      const mockOnRedirect = vi.fn()

      render(<SignInForm {...defaultProps} onRedirect={mockOnRedirect} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.click(
        screen.getByRole('button', { name: /don't have an account\? sign up/i })
      )

      expect(mockOnRedirect).toHaveBeenCalledWith('/register')
    })

    it('should fallback to window.location when sign-up link clicked without onRedirect', async () => {
      const originalLocation = window.location
      const locationMock = {
        ...window.location,
        href: 'about:blank',
      }
      Object.defineProperty(window, 'location', {
        value: locationMock,
        writable: true,
      })

      try {
        render(
          <SignInForm apiUrl="https://api.example.com" enableSSO={false} />
        )

        await waitFor(() => {
          expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
        })

        fireEvent.click(
          screen.getByRole('button', {
            name: /don't have an account\? sign up/i,
          })
        )

        expect(window.location.href).toBe('/register')
      } finally {
        Object.defineProperty(window, 'location', {
          value: originalLocation,
          writable: true,
        })
      }
    })
  })

  describe('Props and Configuration', () => {
    it('should apply custom className', async () => {
      render(<SignInForm {...defaultProps} className="custom-class" />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      const form = screen
        .getByRole('button', { name: /sign in/i })
        .closest('form')
      expect(form).toHaveClass('custom-class')
    })

    it('should handle missing optional props', async () => {
      render(<SignInForm apiUrl="https://api.example.com" enableSSO={false} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      expect(screen.getByLabelText(/email/i)).toBeInTheDocument()
      expect(screen.getByLabelText(/password/i)).toBeInTheDocument()
    })
  })

  describe('Error Handling', () => {
    it('should display error messages', async () => {
      mockAuthClient.login.mockRejectedValue(new Error('Network error'))

      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'password123' },
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      await waitFor(() => {
        expect(
          screen.getByText(/invalid email or password/i)
        ).toBeInTheDocument()
      })
    })

    it('shows a connectivity message, not bad credentials, when the request never reaches the server', async () => {
      mockAuthClient.login.mockRejectedValue(new TypeError('Failed to fetch'))

      render(<SignInForm {...defaultProps} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'password123' },
      })
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      await waitFor(() => {
        expect(
          screen.getByText(/unable to reach the server/i)
        ).toBeInTheDocument()
      })
      expect(
        screen.queryByText(/invalid email or password/i)
      ).not.toBeInTheDocument()
    })

    it('should clear error on successful retry', async () => {
      mockAuthClient.login
        .mockRejectedValueOnce(new Error('First error'))
        .mockResolvedValueOnce({
          user: mockUser,
          success: true,
          message: 'Login successful',
        })

      const mockOnSuccess = vi.fn()

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)

      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'password123' },
      })
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      await waitFor(() => {
        expect(
          screen.getByText(/invalid email or password/i)
        ).toBeInTheDocument()
      })

      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

      await waitFor(() => {
        expect(mockOnSuccess).toHaveBeenCalledWith(mockUser)
        expect(
          screen.queryByText(/invalid email or password/i)
        ).not.toBeInTheDocument()
      })
    })
  })

  // A password-verified login that mints no session (the backend is waiting on
  // a passkey step this form does not implement) must surface an error rather
  // than redirect — a redirect lands on a protected route that bounces the
  // user right back here, looping with nothing on screen to explain it.
  describe('Sessionless MFA response', () => {
    const fillAndSubmit = async () => {
      await waitFor(() => {
        expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
      })
      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: 'test@example.com' },
      })
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: 'password123' },
      })
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    }

    it('shows an error and does not call onSuccess on mfa_required', async () => {
      const mockOnSuccess = vi.fn()
      mockAuthClient.login.mockResolvedValue({
        user: mockUser,
        success: false,
        status: 'mfa_required',
        mfaToken: 'mfa-token-123',
      })

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)
      await fillAndSubmit()

      await waitFor(() => {
        expect(
          screen.getByText(/requires passkey verification/i)
        ).toBeInTheDocument()
      })
      expect(mockOnSuccess).not.toHaveBeenCalled()
    })

    it('distinguishes forced enrollment from a plain challenge', async () => {
      mockAuthClient.login.mockResolvedValue({
        user: mockUser,
        success: false,
        status: 'mfa_enrollment_required',
        mfaToken: 'mfa-token-123',
      })

      render(<SignInForm {...defaultProps} />)
      await fillAndSubmit()

      await waitFor(() => {
        expect(screen.getByText(/must enroll a passkey/i)).toBeInTheDocument()
      })
    })

    it('re-enables the form so the user can try another account', async () => {
      mockAuthClient.login.mockResolvedValue({
        user: mockUser,
        success: false,
        status: 'mfa_required',
      })

      render(<SignInForm {...defaultProps} />)
      await fillAndSubmit()

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /sign in/i })
        ).not.toBeDisabled()
      })
    })

    // Pre-MFA backends send no `status` at all; the client reads that as
    // authenticated, and the guard must not trip on it.
    it('lets a statusless success through', async () => {
      const mockOnSuccess = vi.fn()
      mockAuthClient.login.mockResolvedValue({
        user: mockUser,
        success: true,
        message: 'Login successful',
      })

      render(<SignInForm {...defaultProps} onSuccess={mockOnSuccess} />)
      await fillAndSubmit()

      await waitFor(() => {
        expect(mockOnSuccess).toHaveBeenCalledWith(mockUser)
      })
    })
  })
})

describe('mfaUnsupportedMessage', () => {
  it('names enrollment when the backend forces it', () => {
    expect(mfaUnsupportedMessage('mfa_enrollment_required')).toMatch(
      /must enroll a passkey/i
    )
  })

  it('defaults to the verification challenge', () => {
    expect(mfaUnsupportedMessage('mfa_required')).toMatch(
      /requires passkey verification/i
    )
    expect(mfaUnsupportedMessage(undefined)).toMatch(
      /requires passkey verification/i
    )
  })
})

describe('loginErrorMessage', () => {
  it('treats a fetch TypeError as a connectivity failure', () => {
    expect(loginErrorMessage(new TypeError('Failed to fetch'))).toMatch(
      /reach the server/i
    )
  })

  it('treats a 5xx as a server problem', () => {
    expect(loginErrorMessage({ status: 503 })).toMatch(
      /server ran into a problem/i
    )
    expect(loginErrorMessage({ response: { status: 500 } })).toMatch(
      /server ran into a problem/i
    )
  })

  it('tells a blocked visitor how long the block has left', () => {
    expect(
      loginErrorMessage({
        status: 429,
        message: 'Too many failed attempts. Try again in about 12 minutes.',
      })
    ).toBe('Too many sign-in attempts. Try again in about 12 minutes.')
    expect(
      loginErrorMessage({
        status: 429,
        message: 'Too many failed attempts. Try again in about 1 minute.',
      })
    ).toBe('Too many sign-in attempts. Try again in about 1 minute.')
    // A plain rate limit, or an older server, carries no time.
    expect(loginErrorMessage({ status: 429 })).toMatch(/wait a few minutes/i)
  })

  it('defaults a reached-server auth failure to invalid credentials', () => {
    // 401 with empty body surfaces as the validate-throw (no status).
    expect(
      loginErrorMessage(new Error('Invalid SDK response: expected object'))
    ).toBe('Invalid email or password')
    expect(loginErrorMessage({ status: 401 })).toBe('Invalid email or password')
  })
})
