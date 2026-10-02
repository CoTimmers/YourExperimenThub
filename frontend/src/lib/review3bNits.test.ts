// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readAllPages, isTruncatedList } from '../api/endpoints'
import { PROACTIVE_REFRESH_MARGIN_MS, endSession, startSession, tokenExpiresAt } from '../api/client'
import { en } from './i18n/en'
import { fr } from './i18n/fr'
import { de } from './i18n/de'
import { nl } from './i18n/nl'
import { MAX_REMEMBERED_SLATES, rememberStudySlate, verifiedSlateRank } from './studySlates'
import { DATABASE_TABLE_COLUMNS } from './databaseTables'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('yeh.activeAccountId', 'participant-1')
})

describe('REVIEW-3B nits', () => {
  it('says when a paged list stopped at its page cap', async () => {
    const endless = vi.fn(async (cursor: string | null) => ({ items: [cursor ?? 'first'], nextCursor: `${cursor ?? ''}x` }))
    const truncated = await readAllPages(endless, 3)
    expect(truncated).toHaveLength(3)
    expect(isTruncatedList(truncated)).toBe(true)
    const complete = await readAllPages(async () => ({ items: ['only'], nextCursor: null }), 3)
    expect(isTruncatedList(complete)).toBe(false)
  })

  it('uses the singular for one pending answer in every participant language', () => {
    expect(en.shell.signOutPending(1)).toContain('1 of your study answers has not reached the server yet. If you sign out now, it stays')
    expect(en.shell.signOutPending(2)).toContain('they stay')
    expect(fr.shell.signOutPending(1)).toContain('elle reste sur cet appareil et sera envoyée')
    expect(fr.shell.signOutPending(3)).toContain('elles restent sur cet appareil et seront envoyées')
    expect(de.shell.signOutPending(1)).toContain('bleibt sie auf diesem Gerät und wird gesendet')
    expect(de.shell.signOutPending(2)).toContain('bleiben sie auf diesem Gerät und werden gesendet')
    expect(nl.shell.signOutPending(1)).toContain('heeft de server nog niet bereikt. Als u zich nu afmeldt, blijft het')
    expect(nl.shell.signOutPending(2)).toContain('blijven ze')
  })

  it('caps remembered slates per study: one study never evicts another study’s slate', () => {
    rememberStudySlate('HOME-1', 'home-slate', ['v-1'])
    for (let index = 0; index < MAX_REMEMBERED_SLATES + 5; index += 1) rememberStudySlate('WATCH-2', `watch-${index}`, ['v-2'])
    expect(verifiedSlateRank('HOME-1', 'home-slate', 1, 'v-1')).toBe(1)
    expect(verifiedSlateRank('WATCH-2', 'watch-0', 1, 'v-2')).toBeNull()
    expect(verifiedSlateRank('WATCH-2', `watch-${MAX_REMEMBERED_SLATES + 4}`, 1, 'v-2')).toBe(1)
  })

  it('reads the expiry of an access token (proactive refresh before keepalive reports, R1)', () => {
    const token = `h.${btoa(JSON.stringify({ sub: 'u', exp: 1_900_000_000 }))}.s`
    expect(tokenExpiresAt(token)).toBe(1_900_000_000_000)
    expect(tokenExpiresAt('opaque')).toBeNull()
  })

  it('shows skippedVideoCount as the last column of the users table (FIX-2A handoff §2)', () => {
    expect(DATABASE_TABLE_COLUMNS.users.at(-1)).toBe('skippedVideoCount')
  })

  it('refreshes the access token before it expires while the tab holds it (R1)', async () => {
    vi.useFakeTimers({ now: 1_000_000_000_000 })
    const token = (exp: number) => `h.${btoa(JSON.stringify({ sub: 'u', exp }))}.s`
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ accessToken: token(1_000_000_000 + 3_600) }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      startSession(token(1_000_000_000 + 5 * 60))
      await vi.advanceTimersByTimeAsync(5 * 60_000 - PROACTIVE_REFRESH_MARGIN_MS - 1_000)
      expect(fetchMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/refresh', expect.objectContaining({ method: 'POST' }))
    } finally {
      await endSession()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})

