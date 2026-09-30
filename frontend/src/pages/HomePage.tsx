import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getFeed } from '../api/endpoints.ts'
import type { FeedSort, VideoCard } from '../api/types.ts'
import EmptyState from '../components/EmptyState.tsx'
import VideoGrid from '../components/VideoGrid.tsx'
import { useExperimentParticipant } from '../lib/experimentParticipant.ts'
import { useParticipantStrings } from '../lib/i18n/participant.ts'
import { RANKING_LIMITS } from '../lib/experimentContract.ts'
import {
  experimentWarmupVideoIds,
  type ExperimentDisplayVideoItem,
  type ExperimentDraft,
} from '../lib/experiments.ts'
import { researcherVideoCards } from '../lib/studyVideoCards.ts'
import { useStudySlate } from '../lib/useExperimentRanking.ts'
import RankingDiagnostics from './experiment/RankingDiagnostics.tsx'
import RankingRetry from './experiment/RankingRetry.tsx'
import NoPlayableVideosLeft from './experiment/NoPlayableVideosLeft.tsx'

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

function experimentFeedLimit(experiment: ExperimentDraft | null, available: number): number {
  if (!experiment) return available
  return Math.min(available, Math.max(1, experiment.recommendationLimit || 20))
}

interface HomePageProps {
  /** Study feed mode (long-form platform dataset): rendered by ExperimentPage inside its participant context. */
  experimentOverride?: ExperimentDraft | null
  researcherVideos?: ExperimentDisplayVideoItem[]
  preview?: boolean
  /** Study feed mode: ends the video phase when nothing is left to watch. */
  onComplete?: () => void
}

export default function HomePage({ experimentOverride = null, researcherVideos = [], preview = false, onComplete }: HomePageProps) {
  const t = useParticipantStrings()
  const experiment = experimentOverride
  const participant = useExperimentParticipant()
  /** Ranking diagnostics are shown in the owner preview only — participants must not learn how the feed was produced. */
  const showRankingDiagnostics = participant.researcher
  const researcherFeedActive = Boolean(experiment)
  const [chip, setChip] = useState<Chip>('recommended')
  const sort: FeedSort = chip

  const [videos, setVideos] = useState<VideoCard[]>([])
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
  const feedLimit = experimentFeedLimit(experiment, feedVideos.length)
  // The server ranks every playable study video the participant has not
  // completed (contract C13); this page only hydrates the returned ids.
  const slateInput = useMemo(() => experiment && participant.ready && feedVideos.length > 0 ? {
    code: experiment.code,
    preview: participant.preview,
    participantId: participant.userId,
    algorithmId: participant.preview ? participant.algorithmId : '',
    limit: Math.min(RANKING_LIMITS.maxCandidates, Math.max(1, feedLimit)),
    localOrder: feedVideos.map((video) => video.id),
  } : null, [experiment, feedLimit, feedVideos, participant.algorithmId, participant.preview, participant.ready, participant.userId])
  const { slate, loading: rankingLoading, settled: rankingSettled, failed: rankingFailed, retry: retryRanking } = useStudySlate(slateInput)
  const displayVideos = useMemo(() => {
    if (!experiment) return feedVideos
    const byId = new Map(feedVideos.map((video) => [video.id, video]))
    return (slate?.videoIds ?? [])
      .map((videoId) => byId.get(videoId))
      .filter((video): video is VideoCard => Boolean(video))
      .slice(0, feedLimit)
  }, [experiment, feedLimit, feedVideos, slate])
  const canLoadMore = !researcherFeedActive &&
    nextCursor !== null &&
    error === null &&
    (!experiment || feedVideos.length < Math.max(1, experiment.recommendationLimit || 20))

  if (experiment) {
    // Study feed (ExperimentPage, in the study language): only the server slate
    // of the study's videos — no platform chips, feeds or links.
    return (
      <div>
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
            <div style={{ fontWeight: 600 }}>{experiment.name}</div>
            <div className="muted" style={{ fontSize: 12 }}>{t.study.videoCount(Math.min(experiment.interactionDepth, feedVideos.length))}</div>
          </div>
          <Link to="/participant" className="btn">{t.study.changeCode}</Link>
        </div>

        {participant.assignmentError ? (
          <EmptyState title={t.study.joinErrorTitle} message={participant.assignmentError} icon={<WarningIcon />} />
        ) : !participant.ready ? (
          <div className="page-fallback" role="status">{t.study.preparing}</div>
        ) : rankingFailed ? (
          <RankingRetry onRetry={retryRanking} />
        ) : rankingLoading ? (
          <div className="page-fallback" role="status">
            {showRankingDiagnostics ? 'Running the configured Python recommendation pipeline…' : t.ranking.preparing}
          </div>
        ) : rankingSettled && displayVideos.length === 0 && feedVideos.length > 0 ? (
          slate?.noCandidates && !participant.preview ? (
            // The server progress says whether every video was watched, or nothing playable is left.
            <NoPlayableVideosLeft experimentId={experiment.id} studyCode={experiment.code} onContinue={onComplete} />
          ) : showRankingDiagnostics ? (
            <EmptyState title="No recommendations matched" message="The ranking returned no playable study video (check the pre-filters and the video list)." />
          ) : (
            <EmptyState title={t.study.noVideosNowTitle} message={t.study.noVideosNowMessage} />
          )
        ) : feedVideos.length === 0 ? (
          <EmptyState title={t.study.noVideosTitle} message={t.study.noVideosMessage} />
        ) : (
          <>
            {showRankingDiagnostics && <RankingDiagnostics slate={slate} />}
            <VideoGrid
              videos={displayVideos}
              experimentCode={experiment.code}
              slate={slate}
              preview={preview}
            />
          </>
        )}
      </div>
    )
  }

  return (
    <div>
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

      {initialError ? (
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
      ) : empty ? (
        <EmptyState title="No videos yet" message="Videos from configured datasets will show up here." />
      ) : (
        <>
          <VideoGrid
            videos={displayVideos}
            loading={loading}
            hasMore={canLoadMore}
            loadMore={() => void loadPage(nextCursor)}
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
