import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Spinner from '../../components/Spinner.tsx'
import { useFeedbackNavigationGuard } from '../../lib/experimentFeedback.ts'
import { useExperimentParticipant } from '../../lib/experimentParticipant.ts'
import { PARTICIPANT_LIMITS } from '../../lib/experimentContract.ts'
import {
  awaitPendingQuestionnaire,
  createQuestionnaireSubmissionId,
  drainOutbox,
  isQuestionnaireSubmissionId,
  recordExperimentQuestionnaireResponses,
  studySessionPrefix,
  type ExperimentDraft,
  type QuestionnaireSubmissionOutcome,
} from '../../lib/experiments.ts'
import { clearQuestionnaireReview, pendingQuestionnaire, questionnaireToReview } from '../../lib/experiments/outbox.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import CharacterCounter from './CharacterCounter.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'
import GuardNotice from './GuardNotice.tsx'
import { useGuardNotice } from './shared.ts'

const SCALE_MAX = 5
/** Bounded wait for the participant's earlier events before the questionnaire is sent. */
export const EARLIER_EVENTS_DRAIN_MS = 10_000
/** Bounded wait for the questionnaire itself before showing the "not sent yet" state. */
export const QUESTIONNAIRE_DELIVERY_WAIT_MS = 20_000
/** While "not sent yet", keep waiting in the background for the outbox to deliver it. */
const BACKGROUND_DELIVERY_WAIT_MS = 30 * 60_000

/**
 * `resuming`: a submission already in the outbox is being delivered (after a
 * reload, or "try again"); `pending`: not delivered yet, kept on this device
 * and retried in the background.
 */
type Phase = 'form' | 'savingEarlier' | 'saving' | 'resuming' | 'pending' | 'changed' | 'rejected'

/**
 * One idempotency key per participant and tab: a retry after a lost answer
 * (or a reload mid-submit) re-posts the same key and the server answers with
 * the stored rows instead of a conflict (contract C12).
 */
function submissionIdFor(experimentId: string, participantId: string): string {
  const key = `${studySessionPrefix(experimentId, participantId)}.questionnaire-submission`
  try {
    const stored = sessionStorage.getItem(key)
    if (isQuestionnaireSubmissionId(stored)) return stored
    const fresh = createQuestionnaireSubmissionId()
    sessionStorage.setItem(key, fresh)
    return fresh
  } catch {
    return createQuestionnaireSubmissionId()
  }
}

/**
 * Answers of a submission still waiting in the outbox (a reload while
 * offline), or refused because the questions changed, to show them again.
 * Only the answers of questions that still exist are used when submitting.
 */
function restoredAnswers(experimentId: string, participantId: string): Record<string, string | number> {
  const earlier = participantId
    ? pendingQuestionnaire(experimentId, participantId) ?? questionnaireToReview(experimentId, participantId)
    : null
  const answers: Record<string, string | number> = {}
  for (const response of earlier?.responses ?? []) {
    answers[response.questionId] = response.answerValue ?? response.answerText
  }
  return answers
}

/**
 * The final questionnaire (the researcher's own question texts; the chrome is
 * in the study language). Submitting first waits (bounded) for the
 * participant's earlier events to reach the server, then sends the answers
 * through the outbox — offline answers are kept on this device and sent when
 * the connection returns — and only then completes the study.
 */
export default function FinalQuestionnaire({
  experiment,
  onComplete,
  onQuestionsChanged,
}: {
  experiment: ExperimentDraft
  onComplete: () => void
  /** The server refused the answers because the questions changed: reload the study (this page keeps the answers). */
  onQuestionsChanged?: () => void
}) {
  const t = useParticipantStrings()
  const formId = useId()
  const participant = useExperimentParticipant()
  const preview = participant.preview
  const participantId = participant.userId
  const [submissionId] = useState(() => submissionIdFor(experiment.id, participantId || 'preview'))
  const [answers, setAnswers] = useState<Record<string, string | number>>(() => restoredAnswers(experiment.id, participantId))
  const [phase, setPhase] = useState<Phase>(() => (
    preview || !participantId
      ? 'form'
      : pendingQuestionnaire(experiment.id, participantId)
        ? 'resuming'
        : questionnaireToReview(experiment.id, participantId) ? 'changed' : 'form'
  ))
  const onQuestionsChangedRef = useRef(onQuestionsChanged)
  useEffect(() => {
    onQuestionsChangedRef.current = onQuestionsChanged
  }, [onQuestionsChanged])
  const mounted = useRef(true)
  const onCompleteRef = useRef(onComplete)
  useEffect(() => {
    onCompleteRef.current = onComplete
  }, [onComplete])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /** Stored (or already stored elsewhere) → the study completes; otherwise the matching state. */
  const applyOutcome = useCallback((outcome: QuestionnaireSubmissionOutcome | null) => {
    if (!mounted.current) return
    if (!outcome) {
      // Nothing is waiting any more: let the participant submit (the same submissionId is idempotent).
      setPhase('form')
      return
    }
    if (outcome.status === 'submitted' || outcome.status === 'alreadySubmitted') {
      if (participantId) clearQuestionnaireReview(experiment.id, participantId)
      onCompleteRef.current()
      return
    }
    if (outcome.status === 'changed') {
      // The answers stay on screen (and on this device); the new questions are loaded.
      setPhase('changed')
      onQuestionsChangedRef.current?.()
      return
    }
    setPhase(outcome.status === 'pending' ? 'pending' : 'rejected')
  }, [experiment.id, participantId])

  const questions = experiment.questions.filter((question) => question.text.trim())
  const allAnswered = questions.every((question) => {
    const answer = answers[question.id]
    return question.type === 'text'
      ? typeof answer === 'string' && answer.trim().length > 0
      : typeof answer === 'number' && answer >= 1 && answer <= SCALE_MAX
  })
  const busy = phase === 'savingEarlier' || phase === 'saving' || phase === 'resuming' || phase === 'pending'
  const { notice: guardNotice, show: showGuardNotice } = useGuardNotice(false)
  useFeedbackNavigationGuard(true, t.questionnaire.leaveGuard, showGuardNotice)

  // A submission waiting in the outbox: deliver it now (`resuming`, bounded) or
  // keep waiting in the background (`pending`) and complete once it arrives.
  useEffect(() => {
    if (preview || !participantId || (phase !== 'resuming' && phase !== 'pending')) return
    let cancelled = false
    const resuming = phase === 'resuming'
    const wait = resuming ? QUESTIONNAIRE_DELIVERY_WAIT_MS : BACKGROUND_DELIVERY_WAIT_MS
    void awaitPendingQuestionnaire(experiment, { participantId }, wait, !resuming).then((outcome) => {
      if (cancelled || (phase === 'pending' && outcome?.status === 'pending')) return
      applyOutcome(outcome)
    })
    return () => {
      cancelled = true
    }
  }, [applyOutcome, experiment, participantId, phase, preview])

  async function submitQuestionnaire(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!allAnswered || busy) return
    if (preview) {
      onComplete()
      return
    }
    if (!participant.ready || !participantId) return
    setPhase('savingEarlier')
    await drainOutbox({ experimentId: experiment.id, timeoutMs: EARLIER_EVENTS_DRAIN_MS })
    if (!mounted.current) return
    setPhase('saving')
    // A 409 QUESTIONNAIRE_ALREADY_SUBMITTED (answers stored from another tab
    // or device) also completes the study: the answers are never asked twice.
    const outcome = await recordExperimentQuestionnaireResponses(
      experiment,
      { participantId },
      questions.map((question) => {
        const answer = answers[question.id]
        return {
          questionId: question.id,
          answerText: question.type === 'text' && typeof answer === 'string' ? answer.trim() : '',
          answerValue: question.type !== 'text' && typeof answer === 'number' ? answer : null,
        }
      }),
      submissionId,
      QUESTIONNAIRE_DELIVERY_WAIT_MS,
    )
    applyOutcome(outcome)
  }

  return (
    <section className="questionnaire" aria-labelledby={`${formId}-title`}>
      <style>{PAGE_CSS}</style>
      <div className="questionnaire__head">
        <div className="study-intro__eyebrow">{t.questionnaire.eyebrow}</div>
        <h1 id={`${formId}-title`}>{t.questionnaire.title}</h1>
        <p>{t.questionnaire.intro}</p>
      </div>
      <form className="questionnaire__form" onSubmit={(event) => void submitQuestionnaire(event)}>
        <fieldset disabled={busy} style={{ display: 'grid', gap: 14, margin: 0, padding: 0, border: 0, minWidth: 0 }}>
          {questions.map((question, index) => {
            if (question.type === 'text') {
              const value = typeof answers[question.id] === 'string' ? String(answers[question.id]) : ''
              const inputId = `${formId}-question-${index}`
              return (
                <div className="questionnaire__question" key={question.id}>
                  <label htmlFor={inputId}>
                    {index + 1}. {question.text} <span className="questionnaire__required">({t.common.required})</span>
                  </label>
                  <textarea
                    id={inputId}
                    className="input"
                    maxLength={PARTICIPANT_LIMITS.questionnaireAnswerTextMaxLength}
                    required
                    aria-describedby={`${inputId}-count`}
                    value={value}
                    onChange={(event) => {
                      const next = event.currentTarget.value
                      setAnswers((current) => ({ ...current, [question.id]: next }))
                    }}
                  />
                  <CharacterCounter id={`${inputId}-count`} length={value.length} max={PARTICIPANT_LIMITS.questionnaireAnswerTextMaxLength} />
                </div>
              )
            }

            const scale = Array.from({ length: SCALE_MAX }, (_, position) => {
              const value = position + 1
              return question.type === 'agreement'
                ? { value, label: t.questionnaire.agreement[position], accessibleLabel: undefined }
                : { value, label: String(value), accessibleLabel: t.questionnaire.scaleOption(value, SCALE_MAX) }
            })
            return (
              <fieldset className="questionnaire__question" key={question.id}>
                <legend>
                  {index + 1}. {question.text} <span className="questionnaire__required">({t.common.required})</span>
                </legend>
                <div className="questionnaire__scale">
                  {scale.map((option) => (
                    <label className="questionnaire__scale-option" key={option.value}>
                      <input
                        type="radio"
                        name={`${formId}-question-${index}`}
                        value={option.value}
                        required
                        aria-label={option.accessibleLabel}
                        checked={answers[question.id] === option.value}
                        onChange={() => setAnswers((current) => ({ ...current, [question.id]: option.value }))}
                      />
                      <span aria-hidden={option.accessibleLabel ? true : undefined}>{option.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )
          })}
        </fieldset>
        {(phase === 'savingEarlier' || phase === 'saving' || phase === 'resuming') && (
          <div className="questionnaire__status" role="status" aria-live="polite">
            <Spinner size={20} label={phase === 'savingEarlier' ? t.questionnaire.savingEarlier : t.questionnaire.saving} />
            <span>{phase === 'savingEarlier' ? t.questionnaire.savingEarlier : t.questionnaire.saving}</span>
          </div>
        )}
        {phase === 'pending' && (
          <div className="questionnaire__status" role="status" aria-live="polite">
            <span>{t.questionnaire.pending}</span>
            <button type="button" className="btn" onClick={() => setPhase('resuming')}>{t.common.tryAgain}</button>
          </div>
        )}
        {phase === 'changed' && <div className="form-error" role="alert">{t.questionnaire.changed}</div>}
        {phase === 'rejected' && <div className="form-error" role="alert">{t.questionnaire.rejected}</div>}
        <GuardNotice notice={guardNotice} />
        <div className="questionnaire__actions">
          <button type="submit" className="btn btn-primary" disabled={!allAnswered || busy}>
            {busy ? t.questionnaire.submitting : t.questionnaire.submit}
          </button>
        </div>
      </form>
    </section>
  )
}
