import { useCallback, useState } from 'react'
import type { ChangeEvent, Dispatch, SetStateAction } from 'react'
import type { SharedResearchDatasetSummary } from '../../api/types.ts'
import { downloadText } from '../../lib/download.ts'
import { EXPERIMENT_LIMITS } from '../../lib/experimentContract.ts'
import {
  INTERACTION_IMPORT_TEMPLATE,
  type DatasetMode,
  type ExperimentPurpose,
  type InteractionImportValidation,
  type PlatformVideoSelection,
  type TrainingVideoSelection,
} from '../../lib/experiments.ts'
import { DATASET_OPTIONS } from './options.ts'
import PlatformVideoPicker from './PlatformVideoPicker.tsx'
import TruncatedListNotice from '../../components/TruncatedListNotice.tsx'
import HelpTip from '../../components/HelpTip.tsx'
import YouTubePlaylistDialog from './YouTubePlaylistDialog.tsx'

interface DataStepProps {
  datasetMode: DatasetMode
  chooseDatasetMode: (mode: DatasetMode) => void
  availableDatasets: SharedResearchDatasetSummary[]
  availableDatasetsLoading: boolean
  availableDatasetsError: string | null
  selectedExistingDatasetId: string
  existingDatasetLoadingId: string | null
  chooseSharedDataset: (dataset: SharedResearchDatasetSummary) => Promise<void>
  /** Progress of reading the chosen dataset's tables page by page. */
  existingDatasetProgress: string | null
  /** Data collection started: the dataset, video list and imports can no longer change (contract C14). */
  structureLocked: boolean
  datasetName: string
  setDatasetName: Dispatch<SetStateAction<string>>
  videoIds: string
  setVideoIds: Dispatch<SetStateAction<string>>
  experimentPurpose: ExperimentPurpose
  trainingVideoSelection: TrainingVideoSelection
  loadVideoCsv: (event: ChangeEvent<HTMLInputElement>) => Promise<void>
  csvImportMessage: string | null
  interactions: string
  setInteractions: Dispatch<SetStateAction<string>>
  setInteractionImportMessage: Dispatch<SetStateAction<string | null>>
  interactionValidation: InteractionImportValidation | null
  loadInteractionCsv: (event: ChangeEvent<HTMLInputElement>) => Promise<void>
  interactionImportMessage: string | null
  metadata: string
  setMetadata: Dispatch<SetStateAction<string>>
  needsRatings: boolean
  /**
   * Offer "Videos on this platform": uploads are enabled or a platform video
   * can be picked (capabilities), or the study already uses platform videos.
   */
  platformAvailable: boolean
  platformSelection: PlatformVideoSelection[]
  setPlatformSelection: Dispatch<SetStateAction<PlatformVideoSelection[]>>
  uploadsEnabled: boolean
}

export default function DataStep({
  datasetMode,
  chooseDatasetMode,
  availableDatasets,
  availableDatasetsLoading,
  availableDatasetsError,
  selectedExistingDatasetId,
  existingDatasetLoadingId,
  chooseSharedDataset,
  existingDatasetProgress,
  structureLocked,
  datasetName,
  setDatasetName,
  videoIds,
  setVideoIds,
  experimentPurpose,
  trainingVideoSelection,
  loadVideoCsv,
  csvImportMessage,
  interactions,
  setInteractions,
  setInteractionImportMessage,
  interactionValidation,
  loadInteractionCsv,
  interactionImportMessage,
  metadata,
  setMetadata,
  needsRatings,
  platformAvailable,
  platformSelection,
  setPlatformSelection,
  uploadsEnabled,
}: DataStepProps) {
  const options = DATASET_OPTIONS.filter((option) => option.value !== 'platform' || platformAvailable || datasetMode === 'platform')
  const [playlistDialogOpen, setPlaylistDialogOpen] = useState(false)
  const closePlaylistDialog = useCallback(() => setPlaylistDialogOpen(false), [])
  return (
    <section className="builder-section">
      <div className="builder-section__label">Step 2 of 6</div>
      <h2>Dataset<HelpTip topic="datasetSources" /></h2>
      <p>
        Use a shared dataset{platformAvailable ? ', pick videos hosted on this platform' : ''}, provide external video IDs,
        or import user-item feedback in any supported format.
      </p>
      <fieldset className="builder-lock" disabled={structureLocked}>
      <div className="builder-options">
        {options.map((option) => (
          <label className="builder-option" key={option.value}>
            <input
              type="radio"
              name="dataset"
              checked={datasetMode === option.value}
              onChange={() => chooseDatasetMode(option.value)}
            />
            <span>
              <strong>{option.label}</strong>
              <span>{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {datasetMode === 'existing' ? (
        <div className="builder-datasets">
          <div className="field">
            <label htmlFor="available-dataset">Available datasets</label>
            <select
              id="available-dataset"
              className="input"
              value={selectedExistingDatasetId}
              disabled={availableDatasetsLoading || availableDatasets.length === 0}
              onChange={(event) => {
                const dataset = availableDatasets.find((item) => item.id === event.currentTarget.value)
                if (dataset) void chooseSharedDataset(dataset)
              }}
            >
              <option value="" disabled>
                {availableDatasetsLoading ? 'Loading available datasets...' : 'Choose an available dataset'}
              </option>
              {availableDatasets.map((dataset) => (
                <option key={dataset.id} value={dataset.id}>
                  {dataset.datasetName || dataset.name} ({dataset.videoCount} videos, {dataset.userCount} users, {dataset.interactionCount} interactions)
                </option>
              ))}
            </select>
          </div>
          <TruncatedListNotice list={availableDatasets} what="shared datasets" />
          {!availableDatasetsLoading && availableDatasets.length === 0 && !availableDatasetsError && (
            <div className="builder-dataset-state">No shared datasets are available yet.</div>
          )}
          {existingDatasetLoadingId && (
            <div className="builder-dataset-state" role="status">{existingDatasetProgress ?? 'Loading the selected dataset...'}</div>
          )}
          {availableDatasetsError && (
            <div className="form-error" role="alert" style={{ marginTop: 10 }}>
              {availableDatasetsError}
            </div>
          )}
        </div>
      ) : (
        <div className="field" style={{ marginTop: 16 }}>
          <label htmlFor="dataset-name">Dataset name</label>
          <input id="dataset-name" className="input" value={datasetName} maxLength={EXPERIMENT_LIMITS.datasetNameMaxLength} onChange={(e) => setDatasetName(e.currentTarget.value)} />
        </div>
      )}
      {datasetMode === 'platform' && (
        <PlatformVideoPicker selection={platformSelection} setSelection={setPlatformSelection} uploadsEnabled={uploadsEnabled} />
      )}
      {datasetMode !== 'existing' && datasetMode !== 'platform' && (
        <div className="builder-grid">
          <div className="field">
            <label htmlFor="video-ids">
              {datasetMode === 'interactions'
                ? 'Optional video details'
                : experimentPurpose === 'training' && trainingVideoSelection === 'predefined'
                  ? 'Additional video IDs (optional)'
                  : 'Video IDs'}
            </label>
            <textarea id="video-ids" className="input" value={videoIds} maxLength={EXPERIMENT_LIMITS.videoIdsMaxLength} onChange={(e) => setVideoIds(e.currentTarget.value)} placeholder="dQw4w9WgXcQ | Optional title" />
          </div>
          <div className="builder-video-sources">
            <label className="builder-file" htmlFor="video-csv">
              <strong>{datasetMode === 'interactions' ? 'Add video details from CSV' : 'Load video CSV'}</strong>
              <span>
                Accepted columns: video_id, youtube_id, url or id. Optional column: title.
                {datasetMode === 'interactions' ? ' Video IDs are otherwise read from the feedback rows.' : ''}
              </span>
              <input id="video-csv" className="input" type="file" accept=".csv,text/csv" onChange={(e) => void loadVideoCsv(e)} />
              {csvImportMessage && <span>{csvImportMessage}</span>}
            </label>
            {datasetMode === 'videoIds' && (
              <div className="builder-file">
                <strong>Import a YouTube playlist<HelpTip topic="youtubePlaylist" /></strong>
                <span>
                  Adds the playlist&apos;s videos to the end of the list, with your own YouTube Data API key.
                </span>
                <button type="button" className="btn builder-playlist-open" onClick={() => setPlaylistDialogOpen(true)}>
                  Import playlist…
                </button>
              </div>
            )}
          </div>
          {datasetMode === 'interactions' && (
            <>
              <div className="builder-format">
                <div className="builder-format__head">
                  <div>
                    <strong>Required interaction CSV format</strong>
                    <span>
                      The header and every data row are validated before import. The system creates
                      experiment and source values automatically.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => downloadText(
                      'interaction-import-template.csv',
                      INTERACTION_IMPORT_TEMPLATE,
                      'text/csv;charset=utf-8',
                    )}
                  >
                    Download template
                  </button>
                </div>
                <div className="builder-format__table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Columns</th>
                        <th>Requirement</th>
                        <th>Values</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><code>user_id, video_id, event_type</code></td>
                        <td>Required</td>
                        <td>Participant ID, video ID or URL, and an event such as rating, like, watch_time, click, or a custom type.</td>
                      </tr>
                      <tr>
                        <td><code>rating, liked, watch_time_ms, clicked, feedback_value, text_feedback</code></td>
                        <td>Optional feedback</td>
                        <td>Fill the columns relevant to each row and leave the others empty.</td>
                      </tr>
                      <tr>
                        <td><code>interaction_id, created_at, algorithm_id, rank</code></td>
                        <td>Optional context</td>
                        <td>Interaction IDs are generated when omitted.</td>
                      </tr>
                      <tr>
                        <td>Any additional named columns</td>
                        <td>Optional custom data</td>
                        <td>Stored in the interaction metadata JSON.</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="field">
                <label htmlFor="interactions">User-item feedback rows</label>
                <textarea
                  id="interactions"
                  className="input"
                  value={interactions}
                  maxLength={EXPERIMENT_LIMITS.importedInteractionsMaxLength}
                  onChange={(e) => {
                    setInteractions(e.currentTarget.value)
                    setInteractionImportMessage(null)
                  }}
                  placeholder={`user_id,video_id,event_type,rating,liked,watch_time_ms,feedback_value\nP001,dQw4w9WgXcQ,rating,4,,,\nP002,dQw4w9WgXcQ,click,,,,true`}
                />
                {interactionValidation && (
                  <span
                    className={interactionValidation.valid ? 'builder-import-status' : 'builder-import-status error'}
                    role="status"
                  >
                    {interactionValidation.valid
                      ? `${interactionValidation.rowCount} interactions, ${interactionValidation.userCount} users, and ${interactionValidation.videoCount} videos ready to import.`
                      : interactionValidation.errors.slice(0, 2).join(' ')}
                  </span>
                )}
              </div>
              <label className="builder-file" htmlFor="feedback-csv">
                <strong>Load feedback CSV</strong>
                <span>
                  Start from the template above. Files with missing required columns or incomplete
                  rows are rejected before they can change the experiment database.
                </span>
                <input
                  id="feedback-csv"
                  className="input"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => void loadInteractionCsv(e)}
                />
                {interactionImportMessage && <span>{interactionImportMessage}</span>}
              </label>
            </>
          )}
        </div>
      )}
      </fieldset>
      {playlistDialogOpen && datasetMode === 'videoIds' && !structureLocked && (
        <YouTubePlaylistDialog videoIds={videoIds} setVideoIds={setVideoIds} onClose={closePlaylistDialog} />
      )}
      <div className="field">
        <label htmlFor="metadata">Additional video metadata</label>
        <textarea id="metadata" className="input" disabled={structureLocked} value={metadata} maxLength={EXPERIMENT_LIMITS.importedMetadataMaxLength} onChange={(e) => setMetadata(e.currentTarget.value)} placeholder="JSON, CSV columns, tags, creator labels, duration, topic, language" />
      </div>
      {needsRatings && (
        <div className="builder-warning">
          Item-item collaborative filtering needs historical user-item feedback. Import feedback data or use another recommender.
        </div>
      )}
    </section>
  )
}
