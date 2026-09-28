// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearPendingInvitationToken,
  extractInvitationToken,
  readPendingInvitationToken,
  storePendingInvitationToken,
} from './invitations'

const TOKEN = 'A'.repeat(43)

describe('extractInvitationToken', () => {
  it('prefers the URL fragment (contract C4)', () => {
    expect(extractInvitationToken({ hash: `#${TOKEN}` })).toBe(TOKEN)
    expect(extractInvitationToken({ hash: `#token=${TOKEN}` })).toBe(TOKEN)
    expect(extractInvitationToken({ hash: `#${TOKEN}`, pathToken: 'B'.repeat(43) })).toBe(TOKEN)
  })

  it('accepts the legacy path segment when there is no fragment', () => {
    expect(extractInvitationToken({ hash: '', pathToken: TOKEN })).toBe(TOKEN)
    expect(extractInvitationToken({ pathToken: encodeURIComponent(TOKEN) })).toBe(TOKEN)
  })

  it('rejects malformed or implausible tokens', () => {
    expect(extractInvitationToken({ hash: '#short' })).toBeNull()
    expect(extractInvitationToken({ hash: '#<script>alert(1)</script>' + 'x'.repeat(30) })).toBeNull()
    expect(extractInvitationToken({ hash: `#${'A'.repeat(201)}` })).toBeNull()
    expect(extractInvitationToken({})).toBeNull()
  })
})

describe('pending invitation token storage', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  it('round-trips through sessionStorage and clears', () => {
    storePendingInvitationToken(TOKEN)
    expect(readPendingInvitationToken()).toBe(TOKEN)
    clearPendingInvitationToken()
    expect(readPendingInvitationToken()).toBeNull()
  })

  it('ignores tampered stored values', () => {
    sessionStorage.setItem('yeh.invitation.pendingToken', 'nope')
    expect(readPendingInvitationToken()).toBeNull()
  })
})
