import { useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import {
  EXPERIMENT_CODE_MAX_LENGTH,
  EXPERIMENT_CODE_PATTERN,
  PARTICIPANT_LANGUAGES,
  isParticipantLanguage,
  type ParticipantLanguage,
} from '../lib/experimentContract.ts'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import { loadPublishedStudyByCode } from '../lib/experiments.ts'
import {
  PARTICIPANT_LANGUAGE_NAMES,
  ParticipantLanguageContext,
  loadParticipantStrings,
  participantStrings,
  preferredParticipantLanguage,
  rememberStudyLanguage,
  useParticipantDictionary,
  useStudyLanguage,
  withLanguageParam,
} from '../lib/i18n/participant.ts'

const PAGE_CSS = `
.participant-page { max-width: 920px; margin: 0 auto; padding-top: 36px; }
.participant-panel { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: 1px; background: var(--border); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.participant-main, .participant-side { background: var(--bg-raised); padding: 28px; }
.participant-main h1 { font-size: 28px; font-weight: 650; }
.participant-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.participant-language { display: flex; align-items: center; gap: 8px; color: var(--text-2); font-size: 13px; }
.participant-language select { height: 34px; padding: 0 26px 0 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-input); color: var(--text); }
.participant-main p { color: var(--text-2); line-height: 1.55; margin-top: 10px; max-width: 560px; }
.participant-form { display: flex; gap: 10px; margin-top: 24px; }
.participant-form label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.participant-form .input { text-transform: uppercase; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.participant-side h2 { font-size: 16px; font-weight: 600; margin-bottom: 12px; }
.participant-side p { color: var(--text-2); font-size: 13px; line-height: 1.5; margin-top: 8px; }
.participant-steps { display: grid; gap: 10px; margin: 26px 0 0; padding: 0; list-style: none; }
.participant-step { display: flex; gap: 10px; color: var(--text-2); }
.participant-step b { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 50%; background: var(--chip); color: var(--text); font-size: 12px; flex-shrink: 0; }
@media (max-width: 720px) {
  .participant-panel { grid-template-columns: 1fr; }
  .participant-form { flex-direction: column; }
}
`

function normalizeCode(value: string): string {
  return value.trim().toUpperCase()
}

/**
 * Code entry for participants. No study is known yet, so the page speaks the
 * language of `?lang=` (or the browser's, when a study can use it) and offers
 * a switcher; the choice is kept in `?lang=` and `<html lang>`. Once the code
 * resolves, the study page opens in the study's own language.
 */
export default function ParticipantStartPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [, setSearchParams] = useSearchParams()
  const language = preferredParticipantLanguage(location.search)
  const dictionary = useParticipantDictionary(language)
  const t = dictionary ?? participantStrings(null)
  useStudyLanguage(language)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function chooseLanguage(next: ParticipantLanguage) {
    setSearchParams(
      (current) => {
        // Explicit, English included: it overrides the browser's preference.
        const params = new URLSearchParams(current)
        params.set('lang', next)
        return params
      },
      { replace: true },
    )
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const clean = normalizeCode(code)
    if (!clean || loading) return
    if (clean.length > EXPERIMENT_CODE_MAX_LENGTH || !EXPERIMENT_CODE_PATTERN.test(clean)) {
      setError(t.start.invalidCode)
      return
    }

    setLoading(true)
    setError(null)
    try {
      // The server answers the same 404 for unknown, closed and invite-only codes.
      const study = await loadPublishedStudyByCode(clean)
      if (study) {
        const studyCode = study.experiment.code
        try {
          localStorage.setItem('yeh.activeExperimentCode', studyCode)
        } catch {
          /* Remembering the active code is a convenience only. */
        }
        // The study page speaks the study's language from its first paint.
        const studyLanguage = study.experiment.participantLanguage
        rememberStudyLanguage(studyCode, studyLanguage)
        // Its dictionary first, so the study page needs no loader (it falls back to English if the chunk fails).
        await loadParticipantStrings(studyLanguage).catch(() => undefined)
        navigate(withLanguageParam(`/experiment/${encodeURIComponent(studyCode)}`, studyLanguage))
        return
      }
      setError(t.start.notFound)
    } catch (reason) {
      setError(reason instanceof ApiError && reason.status === 404 ? t.start.notFound : t.start.error)
    } finally {
      setLoading(false)
    }
  }

  // The page's language is on its way (no English flash).
  if (!dictionary) return <ParticipantLoading />

  return (
    <ParticipantLanguageContext.Provider value={language}>
      <div className="participant-page">
        <style>{PAGE_CSS}</style>
        <div className="participant-panel">
          <div className="participant-main">
            <div className="participant-head">
              <h1>{t.start.title}</h1>
              <label className="participant-language">
                <span>{t.start.languageLabel}</span>
                <select
                  value={language}
                  onChange={(event) => {
                    const next = event.currentTarget.value
                    if (isParticipantLanguage(next)) chooseLanguage(next)
                  }}
                >
                  {PARTICIPANT_LANGUAGES.map((option) => (
                    <option key={option} value={option} lang={option}>{PARTICIPANT_LANGUAGE_NAMES[option]}</option>
                  ))}
                </select>
              </label>
            </div>
            <p>{t.start.intro}</p>
            <form className="participant-form" onSubmit={submit}>
              <label htmlFor="participant-code">{t.start.codeLabel}</label>
              <input
                id="participant-code"
                className="input"
                value={code}
                maxLength={EXPERIMENT_CODE_MAX_LENGTH}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setCode(e.currentTarget.value)
                  setError(null)
                }}
                placeholder="EXPT-1234"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'participant-code-error' : undefined}
              />
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? t.start.checking : t.start.submit}
              </button>
            </form>
            {error && <div id="participant-code-error" className="form-error" role="alert" style={{ marginTop: 12 }}>{error}</div>}

            <ol className="participant-steps" aria-label={t.start.stepsLabel}>
              {t.start.steps.map((step, index) => (
                <li key={step} className="participant-step"><b aria-hidden="true">{index + 1}</b><span>{step}</span></li>
              ))}
            </ol>
          </div>
          <aside className="participant-side">
            <h2>{t.start.helpTitle}</h2>
            <p>{t.start.helpCode}</p>
            <p>{t.start.helpInvitation}</p>
            <p>{t.start.helpResume}</p>
          </aside>
        </div>
      </div>
    </ParticipantLanguageContext.Provider>
  )
}
