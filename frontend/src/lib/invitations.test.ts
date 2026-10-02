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
  it('reads the token from the URL fragment only (contract C4)', () => {
    expect(extractInvitationToken(`#${TOKEN}`)).toBe(TOKEN)
    expect(extractInvitationToken(`#token=${TOKEN}`)).toBe(TOKEN)
    expect(extractInvitationToken(`#${encodeURIComponent(TOKEN)}`)).toBe(TOKEN)
  })

  it('rejects malformed, implausible or missing tokens', () => {
    expect(extractInvitationToken('#short')).toBeNull()
    expect(extractInvitationToken('#<script>alert(1)</script>' + 'x'.repeat(30))).toBeNull()
    expect(extractInvitationToken(`#${'A'.repeat(201)}`)).toBeNull()
    expect(extractInvitationToken('')).toBeNull()
    expect(extractInvitationToken(undefined)).toBeNull()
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
