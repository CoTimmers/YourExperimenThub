import { useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../../context/useAuth.ts'
import { useFeedbackNavigationGuard } from '../../lib/experimentFeedback.ts'
import { participantIdentity } from '../../lib/experimentParticipant.ts'
import { recordExperimentQuestionnaireResponses, type ExperimentDraft } from '../../lib/experiments.ts'
import { isResearchPreviewMode } from '../../lib/researchPreview.ts'
import { PAGE_CSS } from './ExperimentStyles.ts'
import GuardNotice from './GuardNotice.tsx'
import { errorMessage, useGuardNotice } from './shared.ts'

const AGREEMENT_SCALE = [
  { value: 1, label: 'Strongly disagree' },
  { value: 2, label: 'Disagree' },
  { value: 3, label: 'Neither agree nor disagree' },
  { value: 4, label: 'Agree' },
  { value: 5, label: 'Strongly agree' },
]

const LIKERT_SCALE = [1, 2, 3, 4, 5].map((value) => ({
  value,
  label: String(value),
}))

export default function FinalQuestionnaire({
  experiment,
  onComplete,
}: {
  experiment: ExperimentDraft
  onComplete: () => void
}) {
  const { user, accountProfile } = useAuth()
  const location = useLocation()
  const preview = isResearchPreviewMode(location.search, accountProfile?.accountType)
  const [answers, setAnswers] = useState<Record<string, string | number>>({})
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const questions = experiment.questions.filter((question) => question.text.trim())
  const allAnswered = questions.every((question) => {
    const answer = answers[question.id]
    return question.type === 'text'
      ? typeof answer === 'string' && answer.trim().length > 0
      : typeof answer === 'number' && answer >= 1 && answer <= 5
  })
  const { notice: guardNotice, show: showGuardNotice } = useGuardNotice(false)
  useFeedbackNavigationGuard(!submitting, 'Submit the final questionnaire before leaving the study.', showGuardNotice)

  async function submitQuestionnaire(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!user || !allAnswered || submitting) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      if (preview) {
        onComplete()
        return
      }
      await recordExperimentQuestionnaireResponses(
        experiment,
        participantIdentity(experiment.id, user, accountProfile),
        questions.map((question) => {
          const answer = answers[question.id]
          return {
            questionId: question.id,
            answerText: question.type === 'text' && typeof answer === 'string' ? answer.trim() : '',
            answerValue: question.type !== 'text' && typeof answer === 'number' ? answer : null,
          }
        }),
      )
      onComplete()
    } catch (error) {
      setSubmitError(errorMessage(error))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="questionnaire" aria-labelledby="questionnaire-title">
      <style>{PAGE_CSS}</style>
      <div className="questionnaire__head">
        <div className="study-intro__eyebrow">Final step</div>
        <h1 id="questionnaire-title">A few final questions</h1>
        <p>Answer every question, then submit your responses to complete the study.</p>
      </div>
      <form className="questionnaire__form" onSubmit={submitQuestionnaire}>
        {questions.map((question, index) => {
          if (question.type === 'text') {
            return (
              <div className="questionnaire__question" key={question.id}>
                <label htmlFor={`question-${question.id}`}>
                  {index + 1}. {question.text} <span className="questionnaire__required">(required)</span>
                </label>
                <textarea
                  id={`question-${question.id}`}
                  className="input"
                  maxLength={10000}
                  required
                  value={typeof answers[question.id] === 'string' ? answers[question.id] : ''}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    setAnswers((current) => ({
                      ...current,
                      [question.id]: value,
                    }))
                  }}
                />
              </div>
            )
          }

          const scale = question.type === 'agreement' ? AGREEMENT_SCALE : LIKERT_SCALE
          return (
            <fieldset className="questionnaire__question" key={question.id}>
              <legend>
                {index + 1}. {question.text} <span className="questionnaire__required">(required)</span>
              </legend>
              <div className="questionnaire__scale">
                {scale.map((option) => (
                  <label className="questionnaire__scale-option" key={option.value}>
                    <input
                      type="radio"
                      name={`question-${question.id}`}
                      value={option.value}
                      required
                      checked={answers[question.id] === option.value}
                      onChange={() => setAnswers((current) => ({
                        ...current,
                        [question.id]: option.value,
                      }))}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )
        })}
        {submitError && <div className="form-error" role="alert">{submitError}</div>}
        <GuardNotice notice={guardNotice} />
        <div className="questionnaire__actions">
          <button type="submit" className="btn btn-primary" disabled={!allAnswered || submitting}>
            {submitting ? 'Submitting...' : 'Submit and complete study'}
          </button>
        </div>
      </form>
    </section>
  )
}
