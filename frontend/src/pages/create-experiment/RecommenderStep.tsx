import type { Dispatch, SetStateAction } from 'react'
import type { PublishedAlgorithmSnapshot } from '../../api/types.ts'
import { PUBLISHED_ALGORITHM_LIMITS } from '../../lib/experimentContract.ts'
import {
  BASELINE_ALGORITHMS,
  POST_FILTER_METHODS,
  PRE_FILTER_METHODS,
  type AlgorithmAssignmentMode,
  type CustomAlgorithmMode,
  type ParticipantMode,
  type PostFilterMethod,
  type PreFilterMethod,
} from '../../lib/experiments.ts'
import { createProjectStarterFiles, type ProjectFiles } from '../../lib/pythonProjects.ts'
import type { PythonProjectAvailability } from '../../lib/researchCapabilities.ts'
import type { ProjectEnvironmentsState } from '../../lib/useProjectEnvironments.ts'
import CustomPythonMethodEditor from './CustomPythonMethodEditor.tsx'
import PublishedAlgorithmCatalog from './PublishedAlgorithmCatalog.tsx'
import PythonMethodOption from './PythonMethodOption.tsx'
import PythonProjectEditor from './PythonProjectEditor.tsx'
import ToggleOption from './ToggleOption.tsx'
import type { PublishedAlgorithmCatalogState } from './usePublishedAlgorithmCatalog.ts'
import HelpTip from '../../components/HelpTip.tsx'

interface RecommenderStepProps {
  preFilteringEnabled: boolean
  setPreFilteringEnabled: Dispatch<SetStateAction<boolean>>
  preFilterMethods: PreFilterMethod[]
  togglePreFilter: (id: PreFilterMethod, checked: boolean) => void
  customPreFilterEnabled: boolean
  setCustomPreFilterEnabled: Dispatch<SetStateAction<boolean>>
  customPreFilterName: string
  setCustomPreFilterName: Dispatch<SetStateAction<string>>
  customPreFilterCode: string
  setCustomPreFilterCode: Dispatch<SetStateAction<string>>
  algorithms: string[]
  toggleAlgorithm: (id: string, checked: boolean) => void
  publishedAlgorithms: PublishedAlgorithmSnapshot[]
  setPublishedAlgorithms: Dispatch<SetStateAction<PublishedAlgorithmSnapshot[]>>
  catalog: PublishedAlgorithmCatalogState
  customAlgorithmEnabled: boolean
  setCustomAlgorithmEnabled: Dispatch<SetStateAction<boolean>>
  customAlgorithmName: string
  setCustomAlgorithmName: Dispatch<SetStateAction<string>>
  customAlgorithmCode: string
  setCustomAlgorithmCode: Dispatch<SetStateAction<string>>
  customAlgorithmMode: CustomAlgorithmMode
  setCustomAlgorithmMode: Dispatch<SetStateAction<CustomAlgorithmMode>>
  customProjectFiles: ProjectFiles
  setCustomProjectFiles: Dispatch<SetStateAction<ProjectFiles>>
  customProjectEnvironmentId: string
  setCustomProjectEnvironmentId: Dispatch<SetStateAction<string>>
  /** Whether the server can run Python projects (contract P5); pending while capabilities load. */
  projectAvailability: PythonProjectAvailability
  projectEnvironments: ProjectEnvironmentsState
  /** Saved experiment id for sandbox validation samples; '' before the first save. */
  savedExperimentId: string
  algorithmCount: number
  participantMode: ParticipantMode
  algorithmAssignmentMode: AlgorithmAssignmentMode
  setAlgorithmAssignmentMode: Dispatch<SetStateAction<AlgorithmAssignmentMode>>
  postFilteringEnabled: boolean
  setPostFilteringEnabled: Dispatch<SetStateAction<boolean>>
  postFilterMethods: PostFilterMethod[]
  togglePostFilter: (id: PostFilterMethod, checked: boolean) => void
  customPostFilterEnabled: boolean
  setCustomPostFilterEnabled: Dispatch<SetStateAction<boolean>>
  customPostFilterName: string
  setCustomPostFilterName: Dispatch<SetStateAction<string>>
  customPostFilterCode: string
  setCustomPostFilterCode: Dispatch<SetStateAction<string>>
}

export default function RecommenderStep({
  preFilteringEnabled,
  setPreFilteringEnabled,
  preFilterMethods,
  togglePreFilter,
  customPreFilterEnabled,
  setCustomPreFilterEnabled,
  customPreFilterName,
  setCustomPreFilterName,
  customPreFilterCode,
  setCustomPreFilterCode,
  algorithms,
  toggleAlgorithm,
  publishedAlgorithms,
  setPublishedAlgorithms,
  catalog,
  customAlgorithmEnabled,
  setCustomAlgorithmEnabled,
  customAlgorithmName,
  setCustomAlgorithmName,
  customAlgorithmCode,
  setCustomAlgorithmCode,
  customAlgorithmMode,
  setCustomAlgorithmMode,
  customProjectFiles,
  setCustomProjectFiles,
  customProjectEnvironmentId,
  setCustomProjectEnvironmentId,
  projectAvailability,
  projectEnvironments,
  savedExperimentId,
  algorithmCount,
  participantMode,
  algorithmAssignmentMode,
  setAlgorithmAssignmentMode,
  postFilteringEnabled,
  setPostFilteringEnabled,
  postFilterMethods,
  togglePostFilter,
  customPostFilterEnabled,
  setCustomPostFilterEnabled,
  customPostFilterName,
  setCustomPostFilterName,
  customPostFilterCode,
  setCustomPostFilterCode,
}: RecommenderStepProps) {
  const {
    publishFamilyId,
    setPublishFamilyId,
    customAlgorithmDescription,
    setCustomAlgorithmDescription,
    catalogMessage,
    publishAcknowledged,
    setPublishAcknowledged,
    publishingAlgorithm,
    publishCustomAlgorithmVersion,
  } = catalog
  // A draft saved in project mode stays editable even when the executor is
  // down, so only switching *into* project mode is blocked by availability.
  const projectModeDisabled = !projectAvailability.available && customAlgorithmMode !== 'project'

  function chooseProjectMode() {
    setCustomAlgorithmMode('project')
    setCustomProjectFiles((current) => (Object.keys(current).length > 0 ? current : createProjectStarterFiles()))
  }

  return (
    <section className="builder-section">
      <div className="builder-section__label">Step 3 of 6</div>
      <h2>Recommendation pipeline</h2>
      <p>Configure the stages in execution order: optional pre-filtering, recommendation algorithms, then optional post-filtering.</p>
      <div className="builder-pipeline" aria-label="Recommendation pipeline">
        <div className="builder-filter-stage">
          <div className="builder-section__label">Stage 1 · Before ranking<HelpTip topic="preFilters" /></div>
          <ToggleOption
            checked={preFilteringEnabled}
            onChange={setPreFilteringEnabled}
            title="Enable pre-filtering"
            hint="Check this to choose methods that reduce the candidate pool before algorithm scoring."
          />
          {preFilteringEnabled && (
            <div className="builder-filter-methods">
              <h3>Pre-filtering methods</h3>
              <p>Selected methods run in the order shown.</p>
              <div className="builder-grid">
                {PRE_FILTER_METHODS.map((method) => (
                  <PythonMethodOption
                    key={method.id}
                    method={method}
                    checked={preFilterMethods.includes(method.id)}
                    order={preFilterMethods.includes(method.id) ? preFilterMethods.indexOf(method.id) + 1 : null}
                    onChange={(checked) => togglePreFilter(method.id, checked)}
                  />
                ))}
              </div>
              <div className="builder-filter-custom">
                <ToggleOption
                  checked={customPreFilterEnabled}
                  onChange={setCustomPreFilterEnabled}
                  title="Researcher-defined pre-filter"
                  hint={`Write a Python pre_filter(candidate, context) function that runs after the built-ins${preFilterMethods.length > 0 ? ` as step #${preFilterMethods.length + 1}` : ''}.`}
                />
                {customPreFilterEnabled && (
                  <CustomPythonMethodEditor
                    stage="pre"
                    name={customPreFilterName}
                    code={customPreFilterCode}
                    onNameChange={setCustomPreFilterName}
                    onCodeChange={setCustomPreFilterCode}
                  />
                )}
              </div>
            </div>
          )}
        </div>

        <div className="builder-filter-stage">
          <div className="builder-section__label">Stage 2 · Ranking</div>
          <h3>Algorithms<HelpTip topic="algorithms" /></h3>
          <p>Choose one or more Python ranking methods to compare in this study.</p>
          <div className="builder-filter-composition">
            <strong>When several algorithms are checked:</strong> they become separate experimental arms. Each participant is assigned exactly one algorithm by the assignment method below; algorithms are not chained or blended. Numbered badges show assignment order.
          </div>
          <div className="builder-grid">
            {BASELINE_ALGORITHMS.map((algorithm) => (
              <PythonMethodOption
                key={algorithm.id}
                checked={algorithms.includes(algorithm.id)}
                onChange={(checked) => toggleAlgorithm(algorithm.id, checked)}
                method={algorithm}
                order={algorithms.includes(algorithm.id) ? algorithms.indexOf(algorithm.id) + 1 : null}
              />
            ))}
          </div>
          <PublishedAlgorithmCatalog
            algorithms={algorithms}
            publishedAlgorithms={publishedAlgorithms}
            setPublishedAlgorithms={setPublishedAlgorithms}
            catalog={catalog}
          />
          <div className="builder-filter-custom">
            <ToggleOption
              checked={customAlgorithmEnabled}
              onChange={setCustomAlgorithmEnabled}
              title="Researcher-defined algorithm"
              hint={`Write a Python score_candidate(candidate, context) function or a full Python project as its own experimental arm${algorithms.length + publishedAlgorithms.length > 0 ? ` (#${algorithms.length + publishedAlgorithms.length + 1})` : ''}.`}
            />
            {customAlgorithmEnabled && (
              <div className="builder-mode-switch" role="radiogroup" aria-label="Researcher-defined algorithm implementation">
                <label className="builder-option">
                  <input
                    type="radio"
                    name="custom-algorithm-mode"
                    checked={customAlgorithmMode === 'function'}
                    onChange={() => setCustomAlgorithmMode('function')}
                  />
                  <span>
                    <strong>Quick function</strong>
                    <span>One score_candidate(candidate, context) function in the restricted runtime. The configured pre- and post-filters still apply.</span>
                  </span>
                </label>
                <label className={`builder-option${projectModeDisabled ? ' disabled' : ''}`}>
                  <input
                    type="radio"
                    name="custom-algorithm-mode"
                    checked={customAlgorithmMode === 'project'}
                    disabled={projectModeDisabled}
                    onChange={chooseProjectMode}
                  />
                  <span>
                    <strong>Python project</strong>
                    <span>
                      Several files, a Recommender class, numpy and scikit-learn, optionally your own pinned packages, run in an isolated sandbox. Replaces the configured filters for this arm.
                      {projectAvailability.available ? '' : ` ${projectAvailability.reason}`}
                    </span>
                  </span>
                </label>
              </div>
            )}
            {customAlgorithmEnabled && customAlgorithmMode === 'project' && (
              <PythonProjectEditor
                name={customAlgorithmName}
                onNameChange={setCustomAlgorithmName}
                files={customProjectFiles}
                onFilesChange={setCustomProjectFiles}
                environmentId={customProjectEnvironmentId}
                onEnvironmentChange={setCustomProjectEnvironmentId}
                environments={projectEnvironments}
                availability={projectAvailability}
                savedExperimentId={savedExperimentId}
              />
            )}
            {customAlgorithmEnabled && customAlgorithmMode === 'function' && (
              <>
                <CustomPythonMethodEditor
                  stage="algorithm"
                  name={customAlgorithmName}
                  code={customAlgorithmCode}
                  onNameChange={setCustomAlgorithmName}
                  onCodeChange={setCustomAlgorithmCode}
                />
                <div className="builder-catalog" style={{ marginTop: 12 }}>
                  <h4>{publishFamilyId ? 'Publish a new immutable version' : 'Publish to the researcher catalog'}</h4>
                  <p className="muted">
                    Publishing is optional and explicit. The Python source, documentation, author, version, and checksum become publicly inspectable and reusable. Existing experiments retain their exact snapshot after later versions or unpublishing.
                  </p>
                  <div className="field">
                    <label htmlFor="custom-algorithm-description">Public description</label>
                    <textarea
                      id="custom-algorithm-description"
                      className="input"
                      value={customAlgorithmDescription}
                      onChange={(event) => setCustomAlgorithmDescription(event.currentTarget.value)}
                      placeholder="Explain what this ranking method optimizes, the data it needs, and important limitations."
                      maxLength={PUBLISHED_ALGORITHM_LIMITS.descriptionMaxLength}
                    />
                  </div>
                  {catalogMessage && <div className="builder-expression-status valid" role="status">{catalogMessage}</div>}
                  <label className="builder-option">
                    <input
                      type="checkbox"
                      checked={publishAcknowledged}
                      onChange={(event) => setPublishAcknowledged(event.currentTarget.checked)}
                    />
                    <span>
                      <strong>I understand this publication is public</strong>
                      <span>The Python source becomes publicly inspectable and reusable. Existing experiments retain their immutable snapshot even after a new version or unpublishing.</span>
                    </span>
                  </label>
                  <div className="builder-catalog__actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={publishingAlgorithm || !publishAcknowledged}
                      onClick={() => void publishCustomAlgorithmVersion()}
                    >
                      {publishingAlgorithm ? 'Validating and publishing…' : publishFamilyId ? 'Publish new version' : 'Validate and publish publicly'}
                    </button>
                    {publishFamilyId && (
                      <button type="button" className="btn btn-ghost" onClick={() => setPublishFamilyId('')}>Publish as a new algorithm instead</button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
          {algorithmCount > 1 && participantMode === 'openCode' && (
            <>
            <div className="builder-section__label" style={{ marginTop: 16 }}>Participant assignment<HelpTip topic="assignment" /></div>
            <div className="builder-options">
              <label className="builder-option">
                <input
                  type="radio"
                  name="algorithm-assignment"
                  checked={algorithmAssignmentMode === 'roundRobin'}
                  onChange={() => setAlgorithmAssignmentMode('roundRobin')}
                />
                <span>
                  <strong>Round-robin participant assignment</strong>
                  <span>The first participant gets the first recommender, the second gets the next, then the sequence loops.</span>
                </span>
              </label>
              <label className="builder-option">
                <input
                  type="radio"
                  name="algorithm-assignment"
                  checked={algorithmAssignmentMode === 'manual'}
                  onChange={() => setAlgorithmAssignmentMode('manual')}
                />
                <span>
                  <strong>Manual participant assignment</strong>
                  <span>Use participant_id,algorithm_id rows in the participant list.</span>
                </span>
              </label>
            </div>
            </>
          )}
        </div>

        <div className="builder-filter-stage">
          <div className="builder-section__label">Stage 3 · After ranking<HelpTip topic="postFilters" /></div>
          <ToggleOption
            checked={postFilteringEnabled}
            onChange={setPostFilteringEnabled}
            title="Enable post-filtering"
            hint="Check this to choose methods that re-rank the scored list before it is shown."
          />
          {postFilteringEnabled && (
            <div className="builder-filter-methods">
              <h3>Post-filtering methods</h3>
              <p>Selected methods run in the order shown.</p>
              <div className="builder-filter-composition">
                <strong>When several methods are checked:</strong> each one re-ranks the output of the previous method in numbered order. Later methods therefore have more influence on the final order, and a researcher-defined formula runs last.
              </div>
              <div className="builder-grid">
                {POST_FILTER_METHODS.map((method) => (
                  <PythonMethodOption
                    key={method.id}
                    method={method}
                    checked={postFilterMethods.includes(method.id)}
                    order={postFilterMethods.includes(method.id) ? postFilterMethods.indexOf(method.id) + 1 : null}
                    onChange={(checked) => togglePostFilter(method.id, checked)}
                  />
                ))}
              </div>
              <div className="builder-filter-custom">
                <ToggleOption
                  checked={customPostFilterEnabled}
                  onChange={setCustomPostFilterEnabled}
                  title="Researcher-defined post-filter"
                  hint={`Write a Python post_filter(candidate, context) function that runs after the built-ins${postFilterMethods.length > 0 ? ` as step #${postFilterMethods.length + 1}` : ''}.`}
                />
                {customPostFilterEnabled && (
                  <CustomPythonMethodEditor
                    stage="post"
                    name={customPostFilterName}
                    code={customPostFilterCode}
                    onNameChange={setCustomPostFilterName}
                    onCodeChange={setCustomPostFilterCode}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
