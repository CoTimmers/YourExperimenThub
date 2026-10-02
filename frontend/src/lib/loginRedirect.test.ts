import { describe, expect, it } from 'vitest'
import { loginPathFor } from './loginRedirect'

describe('loginPathFor', () => {
  it('brings the user back and keeps the role', () => {
    expect(loginPathFor({ pathname: '/researcher/experiments/new', search: '' }, 'researcher'))
      .toBe('/login?role=researcher&from=%2Fresearcher%2Fexperiments%2Fnew')
    expect(loginPathFor({ pathname: '/history', search: '?x=1' })).toBe('/login?from=%2Fhistory%3Fx%3D1')
  })

  it('keeps the study language of the page (invitation links carry ?lang=)', () => {
    const url = new URL(loginPathFor({ pathname: '/participant/invite', search: '?lang=fr' }, 'participant'), 'http://x.invalid')
    expect(url.pathname).toBe('/login')
    expect(url.searchParams.get('lang')).toBe('fr')
    expect(url.searchParams.get('role')).toBe('participant')
    expect(url.searchParams.get('from')).toBe('/participant/invite?lang=fr')
    // Unknown languages are not carried.
    expect(new URL(loginPathFor({ pathname: '/participant', search: '?lang=xx' }), 'http://x.invalid').searchParams.get('lang')).toBeNull()
  })
})
