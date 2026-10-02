// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import { AUTH_LIMITS } from '../lib/authLimits'
import LoginPage from './LoginPage'
import RegisterPage from './RegisterPage'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', () => ({
  getRegistrationOptions: vi.fn(() => Promise.resolve({ researcherSignup: 'code' })),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const researcher: User = { id: 'r1', email: 'r@example.com', handle: 'lab', displayName: 'Lab', description: '', avatarColor: '#000', accountType: 'researcher', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null }

function auth(user: User | null): AuthContextValue {
  return {
    user,
    accountProfile: user ? { accountType: user.accountType } : null,
    ready: true,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn(),
    updateUser: vi.fn(),
    forgetDeletedAccount: vi.fn(),
  }
}

let root: Root | null = null
let container: HTMLDivElement
let landed = ''

function Landing() {
  const location = useLocation()
  landed = `${location.pathname}${location.search}`
  return <div>landed</div>
}

async function mount(entry: string | { pathname: string; search?: string; state?: unknown }, user: User | null, page = <LoginPage />) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  landed = ''
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={auth(user)}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/login" element={page} />
            <Route path="/register" element={page} />
            <Route path="*" element={<Landing />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  container?.remove()
})

describe('sign-in redirect targets', () => {
  it.each([
    ['%2F%2Fevil.com'],
    ['%2F%5Cevil.com'],
    ['%2F%255Cevil.com'],
    ['https%3A%2F%2Fevil.com'],
    ['%2F%09%2Fevil.com'],
    ['javascript%3Aalert(1)'],
  ])('ignores the hostile from=%s and goes to the account home', async (from) => {
    await mount(`/login?from=${from}`, researcher)
    expect(landed).toBe('/researcher')
  })

  it('ignores a hostile state.from as well', async () => {
    await mount({ pathname: '/login', state: { from: '/\\evil.com' } }, researcher)
    expect(landed).toBe('/researcher')
  })

  it('follows a local from (query or state)', async () => {
    await mount(`/login?from=${encodeURIComponent('/experiment/ABC?pid=1')}`, researcher)
    expect(landed).toBe('/experiment/ABC?pid=1')
    await act(async () => root!.unmount())
    await mount({ pathname: '/register', state: { from: '/datasets' } }, researcher, <RegisterPage />)
    expect(landed).toBe('/datasets')
  })
})

describe('registration field limits', () => {
  it('caps every input at the server limit', async () => {
    await mount('/register?role=researcher', null, <RegisterPage />)
    const input = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!
    expect(input('reg-email').maxLength).toBe(AUTH_LIMITS.emailMaxLength)
    expect(input('reg-handle').maxLength).toBe(AUTH_LIMITS.handleMaxLength + 1)
    expect(input('reg-name').maxLength).toBe(AUTH_LIMITS.displayNameMaxLength)
    expect(input('reg-password').maxLength).toBe(AUTH_LIMITS.passwordMaxLength)
    expect(input('reg-code').maxLength).toBe(AUTH_LIMITS.researcherSignupCodeMaxLength)
  })

  it('caps the sign-in inputs too', async () => {
    await mount('/login', null)
    expect(container.querySelector<HTMLInputElement>('#login-email')!.maxLength).toBe(AUTH_LIMITS.emailMaxLength)
    expect(container.querySelector<HTMLInputElement>('#login-password')!.maxLength).toBe(AUTH_LIMITS.passwordMaxLength)
  })
})
