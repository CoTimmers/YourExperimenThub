import { describe, expect, it } from 'vitest'
import { PARTICIPANT_LANGUAGES } from '../experimentContract'
import { loadPrivacyNotice, type PrivacyNoticeText } from './privacyNotice'

// The privacy notice exists in the four participant languages with the same
// structure (tsc checks the keys; this checks what tsc cannot).
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(strings)
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

describe('privacy notice translations', () => {
  it('has the same sections, lists and no empty text in every language, really translated', async () => {
    const notices = await Promise.all(PARTICIPANT_LANGUAGES.map((language) => loadPrivacyNotice(language)))
    const shape = (notice: PrivacyNoticeText) => ({
      sections: notice.sections.map((section) => [section.paragraphs?.length ?? 0, section.items?.length ?? 0]),
      rights: notice.rights.items.length,
    })
    const [english, ...others] = notices
    for (const [index, notice] of others.entries()) {
      const language = PARTICIPANT_LANGUAGES[index + 1]
      expect(shape(notice), language).toEqual(shape(english!))
      const texts = strings(notice)
      for (const text of texts) expect(text.trim(), language).not.toBe('')
      const englishTexts = new Set(strings(english))
      expect(texts.filter((text) => englishTexts.has(text)), language).toEqual([])
    }
  })

  it('states the backup and log retentions through their placeholders, once each, in every language', async () => {
    for (const language of PARTICIPANT_LANGUAGES) {
      const notice = await loadPrivacyNotice(language)
      for (const placeholder of ['{backupDays}', '{logDays}']) {
        expect(strings(notice).filter((text) => text.includes(placeholder)), `${language} ${placeholder}`).toHaveLength(1)
        expect(notice.sections.flatMap((section) => section.items ?? []).filter((item) => item.includes(placeholder)), `${language} ${placeholder}`).toHaveLength(1)
      }
      expect(notice.backupRetentionUnknown.includes('{'), language).toBe(false)
      expect(notice.logRetentionUnknown.includes('{'), language).toBe(false)
    }
  })
})
