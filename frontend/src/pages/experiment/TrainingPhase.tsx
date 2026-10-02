import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import EmptyState from '../../components/EmptyState.tsx'
import { useExperimentParticipant } from '../../lib/experimentParticipant.ts'
import type { ExperimentDisplayVideoItem, ExperimentDraft } from '../../lib/experiments.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { trainingVideoIds } from '../../lib/studyVideoSelection.ts'
import MandatoryWarmupPhase from './WarmupPhase.tsx'

/**
 * The collection phase of a training study: the researcher's predefined videos
 * or a per-participant random sample, both limited to the study's playable
 * member videos (see `trainingVideoIds`).
 */
export default function TrainingExperimentPhase({
  experiment,
  externalItems,
  platformItems,
  rowDurations,
  onComplete,
}: {
  experiment: ExperimentDraft
  externalItems: ExperimentDisplayVideoItem[]
  platformItems: ExperimentDisplayVideoItem[]
  rowDurations?: ReadonlyMap<string, number>
  onComplete: () => void
}) {
  const t = useParticipantStrings()
  // The stable order seed is the server-assigned participant id (previews: a fixed seed).
  const participant = useExperimentParticipant()
  const participantSeed = participant.preview ? 'preview' : participant.userId
  const playableMemberIds = useMemo(
    () => [...externalItems, ...platformItems].filter((item) => item.playable).map((item) => item.id),
    [externalItems, platformItems],
  )
  const videoIds = useMemo(
    () => trainingVideoIds(experiment, playableMemberIds, participantSeed),
    [experiment, participantSeed, playableMemberIds],
  )

  if (videoIds.length === 0) {
    return (
      <EmptyState
        title={t.study.noVideosTitle}
        message={t.phase.noVideosMessage}
        action={<Link to="/participant" className="btn">{t.phase.backToCodeEntry}</Link>}
      />
    )
  }

  return (
    <MandatoryWarmupPhase
      experiment={experiment}
      videoIds={videoIds}
      externalItems={externalItems}
      rowDurations={rowDurations}
      phase="collection"
      onComplete={onComplete}
    />
  )
}
