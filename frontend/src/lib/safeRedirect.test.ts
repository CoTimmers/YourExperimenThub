import { describe, expect, it } from 'vitest'
import { MAX_REDIRECT_PATH_LENGTH, isLocalPath, redirectTarget } from './safeRedirect'

describe('isLocalPath (sign-in redirect targets)', () => {
  it.each([
    '/',
    '/researcher',
    '/experiment/ABC?pid=1&lang=fr',
    '/watch/x#t',
    '/search?q=hello%20world',
    '/experiment/STUDY-1?PROLIFIC_PID=5f%2Fabc',
    '/participant/invite?lang=de',
  ])('accepts the local path %s', (value) => {
    expect(isLocalPath(value)).toBe(true)
  })

  it.each([
    ['protocol-relative', '//evil.com'],
    ['protocol-relative with path', '//evil.com/researcher'],
    ['slash-backslash', '/\\evil.com'],
    ['double backslash', '\\\\evil.com'],
    ['backslash later in the path', '/a\\b'],
    ['encoded backslash', '/%5Cevil.com'],
    ['encoded lower-case backslash', '/%5cevil.com'],
    ['encoded slashes', '/%2F%2Fevil.com'],
    ['encoded slash after the first', '/%2Fevil.com'],
    ['double-encoded slashes', '/%252F%252Fevil.com'],
    ['double-encoded backslash', '/%255Cevil.com'],
    ['absolute https URL', 'https://evil.com'],
    ['absolute URL with a local-looking path', 'https://evil.com/researcher'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['data scheme', 'data:text/html,<script>alert(1)</script>'],
    ['tab stripped by the URL parser', '/\t/evil.com'],
    ['newline stripped by the URL parser', '/\n/evil.com'],
    ['carriage return', '/\r/evil.com'],
    ['encoded tab', '/%09/evil.com'],
    ['encoded newline', '/%0A/evil.com'],
    ['fully encoded protocol-relative', '%2F%2Fevil.com'],
    ['leading space', ' /x'],
    ['raw space', '/a b'],
    ['NUL', '/a\u0000b'],
    ['DEL', '/a\u007fb'],
    ['line separator', '/a b'],
    ['relative path', 'researcher'],
    ['dot relative path', './researcher'],
    ['malformed percent-encoding', '/%E0%A4%A'],
    ['four levels of encoding', '/%25252F%25252Fevil.com'],
    ['empty string', ''],
  ])('refuses %s', (_label, value) => {
    expect(isLocalPath(value)).toBe(false)
  })

  it('refuses non-strings and very long values', () => {
    for (const value of [undefined, null, 42, {}, ['/researcher'], true]) {
      expect(isLocalPath(value)).toBe(false)
    }
    expect(isLocalPath(`/${'a'.repeat(MAX_REDIRECT_PATH_LENGTH)}`)).toBe(false)
    expect(isLocalPath(`/${'a'.repeat(MAX_REDIRECT_PATH_LENGTH - 1)}`)).toBe(true)
  })
})

describe('redirectTarget', () => {
  it('prefers a local state.from, then a local ?from=, then the fallback', () => {
    expect(redirectTarget({ from: '/researcher' }, '?from=%2Fparticipant')).toBe('/researcher')
    expect(redirectTarget({ from: '//evil.com' }, '?from=%2Fparticipant')).toBe('/participant')
    expect(redirectTarget(null, '?from=%2Fexperiment%2FABC%3Fpid%3D1')).toBe('/experiment/ABC?pid=1')
    expect(redirectTarget(null, '?from=%2F%5Cevil.com')).toBe('/')
    expect(redirectTarget(undefined, '?from=https%3A%2F%2Fevil.com', '/home')).toBe('/home')
    expect(redirectTarget('not-an-object', '')).toBe('/')
  })
})
