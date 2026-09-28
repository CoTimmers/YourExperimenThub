import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getFeed } from '../api/endpoints.ts'
import type { FeedSort, VideoCard } from '../api/types.ts'
import EmptyState from '../components/EmptyState.tsx'
import VideoGrid from '../components/VideoGrid.tsx'
import { useAuth } from '../context/useAuth.ts'
import {
  assignParticipantAlgorithm,
  experimentWarmupVideoIds,
  findExperimentByCode,
  loadOwnedExperimentByCodeFromBackend,
  loadPublishedExperimentByCodeFromBackend,
  type ExperimentDisplayVideoItem,
  type ExperimentDraft,
  type ExperimentParticipantAssignment,
  type ExperimentRecommendationCandidate,
} from '../lib/experiments.ts'
import { fallbackParticipantAssignment, participantIdentity } from '../lib/experimentParticipant.ts'
import { useExperimentRanking } from '../lib/useExperimentRanking.ts'

type Chip = FeedSort

const CHIPS: Array<{ id: Chip; label: string }> = [
  { id: 'recommended', label: 'Recommended' },
  { id: 'latest', label: 'Latest' },
  { id: 'popular', label: 'Popular' },
]

function WarningIcon() {
  return (
    <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  )
}

function feedCandidates(videos: VideoCard[]): ExperimentRecommendationCandidate[] {
  return videos.map((video, index) => ({
    videoId: video.id,
    title: video.title,
    position: index + 1,
    providerId: video.channel.id,
    hasEngagementData: true,
    publishedAt: video.publishedAt,
    viewCount: video.viewCount,
  }))
}

function metadataNumber(value: string): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0
}

function researcherVideoCards(items: ExperimentDisplayVideoItem[]): VideoCard[] {
  return items
    .filter((item) => item.source !== 'unsupported' && item.playable)
    .map((item) => ({
      id: item.id,
      title: item.title,
      thumbnailUrl: item.thumbnailUrl,
      durationSec: item.durationSeconds,
      viewCount: metadataNumber(item.viewCount),
      publishedAt: item.publishedAt,
      channel: {
        id: `research-${item.source}`,
        handle: `research-${item.source}`,
        displayName: item.channelTitle || (item.source === 'youtube' ? 'YouTube' : 'Research dataset'),
        avatarColor: '#6b7280',
      },
    }))
}

function experimentFeedLimit(experiment: ExperimentDraft | null, available: number): number {
  if (!experiment) return available
  return Math.min(available, Math.max(1, experiment.recommendationLimit || 20))
}

function rememberActiveExperiment(code: string): void {
  try {
    localStorage.setItem('yeh.activeExperimentCode', code)
  } catch {
    /* Remembering the active code is a convenience only. */
  }
}

/** Server copy first (published, then the researcher's own drafts); the local cache is an offline fallback. */
async function resolveExperimentByCode(code: string, researcherId: string | undefined): Promise<ExperimentDraft | null> {
  let found: ExperimentDraft | null = null
  try {
    found = (await loadPublishedExperimentByCodeFromBackend(code))?.experiment ?? null
  } catch {
    found = null
  }
  if (!found && researcherId) {
    try {
      found = (await loadOwnedExperimentByCodeFromBackend(code, researcherId))?.experiment ?? null
    } catch {
      found = null
    }
  }
  return found ?? findExperimentByCode(code, researcherId)
}

interface HomePageProps {
  experimentOverride?: ExperimentDraft | null
  researcherVideos?: ExperimentDisplayVideoItem[]
  preview?: boolean
}

export default function HomePage({ experimentOverride = null, researcherVideos = [], preview = false }: HomePageProps) {
  const { code } = useParams()
  const { user, accountProfile } = useAuth()
  const isResearcher = accountProfile?.accountType === 'researcher'
  const researcherId = isResearcher ? user?.id : undefined
  /** Ranking diagnostics are shown to researchers only — participants must not learn how the feed was produced. */
  const showRankingDiagnostics = preview || isResearcher
  const researcherFeedActive = Boolean(experimentOverride)
  const [chip, setChip] = useState<Chip>('recommended')
  const sort: FeedSort = chip
  const [experiment, setExperiment] = useState<ExperimentDraft | null>(null)

  const [videos, setVideos] = useState<VideoCard[]>([])
  const [assignment, setAssignment] = useState<ExperimentParticipantAssignment | null>(null)
  const [assignmentError, setAssignmentError] = useState<string | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const loadPage = useCallback(
    async (cursor: string | null, signal?: AbortSignal) => {
      const seq = ++seqRef.current
      setLoading(true)
      setError(null)
      try {
        const page = await getFeed({ sort, cursor: cursor ?? undefined }, { signal })
        if (seq !== seqRef.current) return
        setVideos((prev) => (cursor ? prev.concat(page.items) : page.items))
        setNextCursor(page.nextCursor)
      } catch (err) {
        if (signal?.aborted || seq !== seqRef.current) return
        setError(err instanceof ApiError ? err.message : 'Could not reach the server. Check your connection and try again.')
      } finally {
        if (seq === seqRef.current) setLoading(false)
      }
    },
    [sort],
  )

  useEffect(() => {
    if (researcherFeedActive) {
      seqRef.current += 1
      setVideos([])
      setNextCursor(null)
      setError(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setVideos([])
    setNextCursor(null)
    void loadPage(null, controller.signal)
    return () => controller.abort() // sort chip changed or page left: drop the stale first page
  }, [loadPage, researcherFeedActive])

  useEffect(() => {
    if (experimentOverride) {
      setExperiment(experimentOverride)
      rememberActiveExperiment(experimentOverride.code)
      return
    }
    if (!code) {
      setExperiment(null)
      setAssignment(null)
      return
    }
    let cancelled = false
    void resolveExperimentByCode(code, researcherId).then((found) => {
      if (cancelled) return
      setExperiment(found)
      if (found) rememberActiveExperiment(found.code)
    })
    return () => {
      cancelled = true
    }
  }, [code, experimentOverride, researcherId])

  useEffect(() => {
    if (!experiment) {
      setAssignment(null)
      setAssignmentError(null)
      return
    }
    let cancelled = false
    const identity = participantIdentity(experiment.id, user, accountProfile)
    setAssignmentError(null)
    if (preview) {
      setAssignment(fallbackParticipantAssignment(experiment, identity.userId))
      return
    }
    setAssignment(null)
    void assignParticipantAlgorithm(experiment, identity)
      .then((next) => {
        if (!cancelled) setAssignment(next)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setAssignmentError(reason instanceof Error ? reason.message : 'Could not assign a study arm.')
      })
    return () => {
      cancelled = true
    }
  }, [accountProfile, experiment, preview, user])

  const rawFeedVideos = useMemo(
    () => (researcherFeedActive ? researcherVideoCards(researcherVideos) : videos),
    [researcherFeedActive, researcherVideos, videos],
  )
  const warmupIds = useMemo(() => new Set(experiment ? experimentWarmupVideoIds(experiment) : []), [experiment])
  const feedVideos = useMemo(
    () => rawFeedVideos.filter((video) => !warmupIds.has(video.id)),
    [rawFeedVideos, warmupIds],
  )
  const initialError = error !== null && feedVideos.length === 0
  const appendError = error !== null && feedVideos.length > 0
  const empty = !loading && error === null && feedVideos.length === 0
  const activeAssignment = assignment
  const feedLimit = experimentFeedLimit(experiment, feedVideos.length)
  const rankingInput = useMemo(() => experiment && activeAssignment ? {
    userId: activeAssignment.userId,
    algorithmId: activeAssignment.algorithmId,
    candidates: feedCandidates(feedVideos),
    limit: feedLimit,
  } : null, [activeAssignment, experiment, feedLimit, feedVideos])
  const {
    recommendations: rankedFeed,
    loading: rankingLoading,
    settled: rankingSettled,
    fallbackUsed,
    warnings: rankingWarnings,
  } = useExperimentRanking(experiment, rankingInput)
  const displayVideos = useMemo(() => {
    if (!experiment || !activeAssignment) return feedVideos
    const byId = new Map(feedVideos.map((video) => [video.id, video]))
    return rankedFeed
      .map((recommendation) => byId.get(recommendation.videoId))
      .filter((video): video is VideoCard => Boolean(video))
      .slice(0, feedLimit)
  }, [activeAssignment, experiment, feedLimit, feedVideos, rankedFeed])
  const canLoadMore = !researcherFeedActive &&
    nextCursor !== null &&
    error === null &&
    (!experiment || feedVideos.length < Math.max(1, experiment.recommendationLimit || 20))

  return (
    <div>
      {code && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
            flexWrap: 'wrap',
            padding: '12px 14px',
            border: '1px solid var(--border)',
            borderRadius: 8,
            background: 'var(--bg-raised)',
            marginBottom: 16,
          }}
        >
          <div>
            <div style={{ fontWeight: 600 }}>{experiment?.name ?? 'Experiment preview'}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              Code {code} | {experiment?.interactionDepth ?? 20} interactions | {experiment?.feedbackTypes.length ?? 0} feedback signals
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Link to="/participant" className="btn">Change code</Link>
            {accountProfile?.accountType === 'researcher' && (
              <Link to="/researcher" className="btn btn-ghost">Researcher dashboard</Link>
            )}
          </div>
        </div>
      )}

      {!researcherFeedActive && (
        <div className="chip-row" role="toolbar" aria-label="Feed filters">
          {CHIPS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={chip === c.id ? 'chip active' : 'chip'}
              aria-pressed={chip === c.id}
              onClick={() => setChip(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      {assignmentError ? (
        <EmptyState title="Could not prepare the study" message={assignmentError} icon={<WarningIcon />} />
      ) : experiment && !assignment ? (
        <div className="page-fallback" role="status">Preparing your assigned study arm…</div>
      ) : rankingLoading ? (
        <div className="page-fallback" role="status">
          {showRankingDiagnostics ? 'Running the configured Python recommendation pipeline…' : 'Preparing your recommendations…'}
        </div>
      ) : initialError ? (
        <EmptyState
          title="Something went wrong"
          message={error ?? undefined}
          icon={<WarningIcon />}
          action={
            <button type="button" className="btn" onClick={() => void loadPage(null)}>
              Retry
            </button>
          }
        />
      ) : experiment && rankingSettled && displayVideos.length === 0 && feedVideos.length > 0 ? (
        showRankingDiagnostics ? (
          <EmptyState title="No recommendations matched" message="The configured pre-filter removed every available video." />
        ) : (
          <EmptyState title="No videos available right now" message="This study has no videos to show at the moment. Please try again later." />
        )
      ) : empty ? (
        <EmptyState title="No videos yet" message={experiment ? 'The selected experiment dataset has no available videos.' : 'Videos from configured datasets will show up here.'} />
      ) : (
        <>
          {showRankingDiagnostics && (fallbackUsed || rankingWarnings.length > 0) && (
            <div className="form-error" role="status" style={{ marginBottom: 12 }}>
              {fallbackUsed ? 'The Python ranking could not run, so dataset order is being shown. ' : ''}
              {rankingWarnings.join(' ')}
            </div>
          )}
          <VideoGrid
            videos={displayVideos}
            loading={loading}
            hasMore={canLoadMore}
            loadMore={() => void loadPage(nextCursor)}
            experimentCode={experiment?.code ?? code}
            preview={preview}
          />
          {appendError && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '24px 0' }}>
              <span className="muted">{error}</span>
              <button type="button" className="btn" onClick={() => void loadPage(nextCursor)}>
                Retry
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
