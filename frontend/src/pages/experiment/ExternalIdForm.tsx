import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { PARTICIPANT_LIMITS } from '../../lib/experimentContract.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { validateExternalId, type ExternalIdProblem } from '../../lib/studySession.ts'
import { PAGE_CSS } from './ExperimentStyles.ts'

/**
 * Asks for the participant identifier the research team handed out. Used when
 * a study assigns arms manually (contract C12): the identifier must be one of
 * the imported participant ids, and the first account that enters it keeps it.
 */
export default function ExternalIdForm({
  studyName,
  initialValue,
  error,
  submitting,
  onSubmit,
}: {
  studyName: string
  initialValue: string
  /** A server refusal, already in the study language. */
  error: string | null
  submitting: boolean
  onSubmit: (externalId: string) => void
}) {
  const t = useParticipantStrings()
  const inputId = useId()
  const [value, setValue] = useState(initialValue)
  const [problem, setProblem] = useState<ExternalIdProblem | null>(null)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const found = validateExternalId(value)
    setProblem(found)
    if (!found) onSubmit(value.trim())
  }

  const message = problem === 'empty'
    ? t.externalId.empty
    : problem === 'tooLong'
      ? t.externalId.tooLong(PARTICIPANT_LIMITS.externalIdMaxLength)
      : error
  return (
    <section className="study-intro" aria-labelledby={`${inputId}-title`}>
      <style>{PAGE_CSS}</style>
      <div className="study-intro__eyebrow">{t.externalId.eyebrow}</div>
      <h1 id={`${inputId}-title`}>{studyName}</h1>
      <p className="study-intro__text">{t.externalId.intro}</p>
      <form onSubmit={submit} noValidate>
        <div className="field" style={{ marginTop: 16 }}>
          <label htmlFor={inputId}>{t.externalId.label}</label>
          <input
            id={inputId}
            className="input"
            value={value}
            maxLength={PARTICIPANT_LIMITS.externalIdMaxLength}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setValue(event.currentTarget.value)
              setProblem(null)
            }}
            aria-invalid={Boolean(message)}
            aria-describedby={message ? `${inputId}-error` : undefined}
            disabled={submitting}
          />
          {message && <div id={`${inputId}-error`} className="form-error" role="alert">{message}</div>}
        </div>
        <div className="study-intro__actions">
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? t.externalId.checking : t.externalId.submit}
          </button>
        </div>
      </form>
    </section>
  )
}
