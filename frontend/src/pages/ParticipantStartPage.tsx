import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import {
  loadPublishedExperimentByCodeFromBackend,
  loadPublishedExperiments,
  type ExperimentDraft,
} from '../lib/experiments.ts'

const PAGE_CSS = `
.participant-page { max-width: 920px; margin: 0 auto; padding-top: 36px; }
.participant-panel { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: 1px; background: var(--border); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.participant-main, .participant-side { background: var(--bg-raised); padding: 28px; }
.participant-main h1 { font-size: 28px; font-weight: 650; }
.participant-main p { color: var(--text-2); line-height: 1.55; margin-top: 10px; max-width: 560px; }
.participant-form { display: flex; gap: 10px; margin-top: 24px; }
.participant-form .input { text-transform: uppercase; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.participant-side h2 { font-size: 16px; font-weight: 600; margin-bottom: 12px; }
.participant-list { display: grid; gap: 10px; }
.participant-chip { text-align: left; padding: 10px; border-radius: 8px; background: var(--chip); }
.participant-chip strong { display: block; font-size: 13px; }
.participant-chip span { display: block; color: var(--text-2); font-size: 12px; margin-top: 2px; }
.participant-steps { display: grid; gap: 10px; margin-top: 26px; }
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

function findByCode(experiments: ExperimentDraft[], code: string): ExperimentDraft | undefined {
  return experiments.find((experiment) => experiment.code.toUpperCase() === code)
}

export default function ParticipantStartPage() {
  const navigate = useNavigate()
  const experiments = useMemo(() => loadPublishedExperiments(), [])
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const published = experiments

  async function submit(e: FormEvent) {
    e.preventDefault()
    const clean = normalizeCode(code)
    if (!clean || loading) return
    const experiment = findByCode(experiments, clean)
    if (experiment) {
      localStorage.setItem('yeh.activeExperimentCode', experiment.code)
      navigate(`/experiment/${experiment.code}`)
      return
    }

    setLoading(true)
    setError(null)
    try {
      const remote = await loadPublishedExperimentByCodeFromBackend(clean)
      if (remote?.experiment) {
        localStorage.setItem('yeh.activeExperimentCode', remote.experiment.code)
        navigate(`/experiment/${remote.experiment.code}`)
        return
      }
      setError('No experiment was found for that code.')
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : 'No experiment was found for that code.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="participant-page">
      <style>{PAGE_CSS}</style>
      <div className="participant-panel">
        <div className="participant-main">
          <h1>Join an online experiment</h1>
          <p>
            Enter the code provided by the researcher. The video interface will look familiar, while the platform
            records the configured interactions and feedback for the study.
          </p>
          <form className="participant-form" onSubmit={submit}>
            <input
              className="input"
              value={code}
              onChange={(e) => {
                setCode(e.currentTarget.value)
                setError(null)
              }}
              placeholder="EXPT-1234"
              aria-label="Experiment code"
            />
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? 'Checking...' : 'Start experiment'}
            </button>
          </form>
          {error && <div className="form-error" role="alert" style={{ marginTop: 12 }}>{error}</div>}

          <div className="participant-steps" aria-label="Participant flow">
            <div className="participant-step"><b>1</b><span>Sign in with your participant or Prolific identity.</span></div>
            <div className="participant-step"><b>2</b><span>Watch and interact with videos according to the study configuration.</span></div>
            <div className="participant-step"><b>3</b><span>Submit the final feedback form when the interaction depth is reached.</span></div>
          </div>
        </div>
        <aside className="participant-side">
          <h2>Available local studies</h2>
          <div className="participant-list">
            {published.length === 0 ? (
              <p className="muted">No published local experiments yet.</p>
            ) : (
              published.map((experiment) => (
                <button
                  key={experiment.id}
                  type="button"
                  className="participant-chip"
                  onClick={() => {
                    setCode(experiment.code)
                    setError(null)
                  }}
                >
                  <strong>{experiment.code}</strong>
                  <span>{experiment.name}</span>
                </button>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
