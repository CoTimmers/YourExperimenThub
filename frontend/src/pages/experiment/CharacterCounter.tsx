import { useParticipantLanguage, useParticipantStrings } from '../../lib/i18n/participant.ts'

/**
 * "123 / 10,000 characters" under a free-text answer. Screen readers hear the
 * remaining count only when it gets low (the last 10 %), not on every key.
 */
export default function CharacterCounter({ id, length, max }: { id: string; length: number; max: number }) {
  const t = useParticipantStrings()
  const language = useParticipantLanguage()
  const remaining = Math.max(0, max - length)
  const low = remaining <= Math.max(20, Math.floor(max * 0.1))
  const format = (value: number) => value.toLocaleString(language)
  return (
    <div className={low ? 'character-counter character-counter--low' : 'character-counter'}>
      <span id={id}>{t.common.characterCount(format(length), format(max))}</span>
      <span className="visually-hidden" aria-live="polite">{low ? t.common.charactersLeft(remaining, format(remaining)) : ''}</span>
    </div>
  )
}
