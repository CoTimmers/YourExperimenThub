import { Link } from 'react-router-dom'
import { useAuth } from '../context/useAuth.ts'

const PAGE_CSS = `
.role-page { max-width: 1180px; margin: 0 auto; padding: 28px 0 56px; }
.role-hero { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(320px, 0.95fr); gap: 36px; align-items: center; min-height: calc(100vh - var(--navbar-h) - 80px); }
.role-copy { min-width: 0; }
.role-copy h1 { max-width: 680px; font-size: 52px; line-height: 1.12; font-weight: 650; letter-spacing: 0; text-wrap: balance; }
.role-copy p { margin-top: 18px; color: var(--text-2); font-size: 17px; line-height: 1.55; max-width: 640px; }
.role-actions { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 28px; }
.role-panel { border: 1px solid var(--border); background: var(--bg-input); border-radius: 8px; overflow: hidden; }
.role-panel__top { padding: 18px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.role-panel__title { font-size: 15px; font-weight: 600; }
.role-panel__grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--border); }
.role-card { min-height: 220px; background: var(--bg-raised); padding: 20px; display: flex; flex-direction: column; justify-content: space-between; transition: background .15s ease; }
.role-card:hover { background: var(--bg-hover); }
.role-card h2 { font-size: 22px; font-weight: 600; }
.role-card p { color: var(--text-2); line-height: 1.45; margin-top: 8px; }
.role-icon { width: 46px; height: 46px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; background: var(--chip); margin-bottom: 20px; color: var(--text); }
.role-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 24px; }
.role-metric { border-top: 1px solid var(--border); padding-top: 12px; min-width: 0; }
.role-metric strong { display: block; font-size: 20px; font-weight: 600; }
.role-metric span { display: block; color: var(--text-2); font-size: 12px; margin-top: 2px; }
@media (max-width: 1040px) {
  .role-copy h1 { font-size: 44px; }
}
@media (max-width: 860px) {
  .role-hero { grid-template-columns: 1fr; min-height: auto; }
  .role-copy h1 { max-width: 720px; font-size: 42px; }
  .role-panel__grid { grid-template-columns: 1fr; }
  .role-card { min-height: 180px; }
}
@media (max-width: 560px) {
  .role-copy h1 { font-size: 34px; line-height: 1.16; }
}
`

function ResearchIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M9 3h6M10 3v5.5L5.2 18a2 2 0 0 0 1.8 3h10a2 2 0 0 0 1.8-3L14 8.5V3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 15h8" strokeLinecap="round" />
    </svg>
  )
}

function ParticipantIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.7-4 4.6-6 8-6s6.3 2 8 6" strokeLinecap="round" />
    </svg>
  )
}

export default function RoleLandingPage() {
  const { user } = useAuth()
  return (
    <div className="role-page">
      <style>{PAGE_CSS}</style>
      <section className="role-hero">
        <div className="role-copy">
          <h1>Run recommender system experiments in a YouTube-like platform.</h1>
          <p>
            Create studies, configure datasets and algorithms, collect participant feedback, and export reusable
            experiment data for other researchers.
          </p>
          <div className="role-actions">
            <Link
              to={user ? '/researcher' : '/login?role=researcher&from=/researcher'}
              state={!user ? { from: '/researcher', role: 'researcher' } : undefined}
              className="btn btn-primary"
            >
              Researcher dashboard
            </Link>
            <Link
              to={user ? '/participant' : '/login?role=participant&from=/participant'}
              state={!user ? { from: '/participant', role: 'participant' } : undefined}
              className="btn"
            >
              Join an experiment
            </Link>
            <Link
              to={user ? '/datasets' : '/login?role=researcher&from=/datasets'}
              state={!user ? { from: '/datasets', role: 'researcher' } : undefined}
              className="btn btn-ghost"
            >
              Shared research datasets
            </Link>
          </div>
          <div className="role-metrics" aria-label="Platform capabilities">
            <div className="role-metric">
              <strong>Python</strong>
              <span>custom recommenders</span>
            </div>
            <div className="role-metric">
              <strong>Full trace</strong>
              <span>views, clicks, feedback</span>
            </div>
            <div className="role-metric">
              <strong>Shareable</strong>
              <span>datasets and baselines</span>
            </div>
          </div>
        </div>

        <div className="role-panel">
          <div className="role-panel__top">
            <div className="role-panel__title">Start as</div>
            <span className="muted">Choose a workspace</span>
          </div>
          <div className="role-panel__grid">
            <Link
              to={user ? '/researcher' : '/login?role=researcher&from=/researcher'}
              state={!user ? { from: '/researcher', role: 'researcher' } : undefined}
              className="role-card"
            >
              <div>
                <span className="role-icon"><ResearchIcon /></span>
                <h2>I am a researcher</h2>
                <p>Design experiments, import datasets, assign algorithms, preview the participant feed, and publish study codes.</p>
              </div>
              <span className="btn">Open dashboard</span>
            </Link>
            <Link
              to={user ? '/participant' : '/login?role=participant&from=/participant'}
              state={!user ? { from: '/participant', role: 'participant' } : undefined}
              className="role-card"
            >
              <div>
                <span className="role-icon"><ParticipantIcon /></span>
                <h2>I am a participant</h2>
                <p>Enter an experiment code, use a familiar video interface, and provide feedback requested by the study.</p>
              </div>
              <span className="btn">Enter code</span>
            </Link>
          </div>
        </div>
      </section>
    </div>
  )
}
