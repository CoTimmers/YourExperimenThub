import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { getFeed } from '../../api/endpoints.ts'
import type { VideoCard } from '../../api/types.ts'
import EmptyState from '../../components/EmptyState.tsx'
import Spinner from '../../components/Spinner.tsx'
import { useAuth } from '../../context/useAuth.ts'
import { participantIdentity } from '../../lib/experimentParticipant.ts'
import { experimentTrainingVideoIds, type ExperimentDisplayVideoItem, type ExperimentDraft } from '../../lib/experiments.ts'
import MandatoryWarmupPhase from './WarmupPhase.tsx'
import { errorMessage } from './shared.ts'

function stableVideoHash(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function stableVideoOrder(videoIds: string[], seed: string): string[] {
  return Array.from(new Set(videoIds)).sort(
    (left, right) => stableVideoHash(`${seed}:${left}`) - stableVideoHash(`${seed}:${right}`),
  )
}

export default function TrainingExperimentPhase({
  experiment,
  externalItems,
  platformItems,
  onComplete,
}: {
  experiment: ExperimentDraft
  externalItems: ExperimentDisplayVideoItem[]
  platformItems: ExperimentDisplayVideoItem[]
  onComplete: () => void
}) {
  const { user, accountProfile } = useAuth()
  const participantId = participantIdentity(experiment.id, user, accountProfile).userId
  const target = Math.max(1, experiment.interactionDepth)
  const predefinedIds = useMemo(() => experimentTrainingVideoIds(experiment), [experiment])
  const configuredIds = useMemo(
    () => [
      ...externalItems.filter((item) => item.playable).map((item) => item.id),
      ...platformItems.filter((item) => item.playable).map((item) => item.id),
    ],
    [externalItems, platformItems],
  )
  const [platformVideoIds, setPlatformVideoIds] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const needsPlatformSample = experiment.trainingVideoSelection === 'random'
    && externalItems.length === 0
    && platformItems.length === 0

  useEffect(() => {
    if (!needsPlatformSample) {
      setPlatformVideoIds([])
      setLoading(false)
      setLoadError(null)
      return
    }

    let cancelled = false
    setLoading(true)
    setLoadError(null)
    async function loadCandidates() {
      const candidates: VideoCard[] = []
      let cursor: string | null = null
      let pageCount = 0
      const desiredPoolSize = Math.min(500, Math.max(target, target * 3))
      do {
        pageCount += 1
        const page = await getFeed({
          sort: 'recommended',
          cursor: cursor ?? undefined,
          limit: Math.min(50, desiredPoolSize - candidates.length),
        })
        candidates.push(...page.items)
        cursor = page.nextCursor
        if (page.items.length === 0) break
      } while (cursor && candidates.length < desiredPoolSize && pageCount < 10)

      if (!cancelled) {
        setPlatformVideoIds(
          stableVideoOrder(candidates.map((video) => video.id), `${experiment.id}:${participantId}`).slice(0, target),
        )
      }
    }

    loadCandidates()
      .catch((loadFailure: unknown) => {
        if (!cancelled) setLoadError(errorMessage(loadFailure))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [experiment.id, needsPlatformSample, participantId, target])

  const videoIds = useMemo(() => {
    if (experiment.trainingVideoSelection === 'predefined') return predefinedIds
    if (configuredIds.length > 0) {
      return stableVideoOrder(configuredIds, `${experiment.id}:${participantId}`).slice(0, target)
    }
    return platformVideoIds
  }, [
    configuredIds,
    experiment.id,
    experiment.trainingVideoSelection,
    participantId,
    platformVideoIds,
    predefinedIds,
    target,
  ])

  if (loading) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }

  if (loadError) {
    return (
      <EmptyState
        title="Could not load the study videos"
        message={loadError}
        action={<Link to="/participant" className="btn">Back to code entry</Link>}
      />
    )
  }
  if (videoIds.length === 0) {
    return (
      <EmptyState
        title="No study videos available"
        message="The configured dataset does not contain videos for this study."
        action={<Link to="/participant" className="btn">Back to code entry</Link>}
      />
    )
  }

  return (
    <MandatoryWarmupPhase
      experiment={experiment}
      videoIds={videoIds}
      externalItems={externalItems}
      phase="collection"
      onComplete={onComplete}
    />
  )
}
