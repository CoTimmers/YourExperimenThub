import type { Dispatch, SetStateAction } from 'react'
import type { ResearchInvitationDelivery } from '../../api/endpoints.ts'
import { EXPERIMENT_LIMITS, SYNTHETIC_LIMITS } from '../../lib/experimentContract.ts'
import type { ParticipantMode, SyntheticPersona } from '../../lib/experiments.ts'
import type { ApiKeyRequirement } from '../../lib/researchCapabilities.ts'
import InvitationResults from './InvitationResults.tsx'
import { PARTICIPANT_MODE_OPTIONS } from './options.ts'
import HelpTip from '../../components/HelpTip.tsx'

interface ParticipantsStepProps {
  participantMode: ParticipantMode
  chooseParticipantMode: (mode: ParticipantMode) => void
  userIds: string
  setUserIds: Dispatch<SetStateAction<string>>
  participantEmailsText: string
  setParticipantEmailsText: Dispatch<SetStateAction<string>>
  setInvitationDeliveries: Dispatch<SetStateAction<ResearchInvitationDelivery[]>>
  participantEmails: string[]
  invitationDeliveries: ResearchInvitationDelivery[]
  openRouterModel: string
  setOpenRouterModel: Dispatch<SetStateAction<string>>
  openRouterKeyRule: ApiKeyRequirement
  openRouterKey: string
  setOpenRouterKey: Dispatch<SetStateAction<string>>
  syntheticPersonas: SyntheticPersona[]
  setSyntheticPersonaCount: (count: number) => void
  syntheticRunCount: number
  updateSyntheticPersona: (id: string, patch: Partial<SyntheticPersona>) => void
  setPromptEditorOpen: Dispatch<SetStateAction<boolean>>
  /** Data collection started: the participant mode and imported participants can no longer change (contract C14). */
  structureLocked: boolean
}

export default function ParticipantsStep({
  participantMode,
  chooseParticipantMode,
  userIds,
  setUserIds,
  participantEmailsText,
  setParticipantEmailsText,
  setInvitationDeliveries,
  participantEmails,
  invitationDeliveries,
  openRouterModel,
  setOpenRouterModel,
  openRouterKeyRule,
  openRouterKey,
  setOpenRouterKey,
  syntheticPersonas,
  setSyntheticPersonaCount,
  syntheticRunCount,
  updateSyntheticPersona,
  setPromptEditorOpen,
  structureLocked,
}: ParticipantsStepProps) {
  return (
    <section className="builder-section">
      <div className="builder-section__label">Step 4 of 6</div>
      <h2>Participants<HelpTip topic="participantModes" /></h2>
      <p>Choose how participants enter the study and how their identity is recorded.</p>
      <fieldset className="builder-lock builder-options" disabled={structureLocked}>
        {PARTICIPANT_MODE_OPTIONS.map((option) => (
          <label className="builder-option" key={option.value}>
            <input
              type="radio"
              name="participant-mode"
              checked={participantMode === option.value}
              onChange={() => chooseParticipantMode(option.value)}
            />
            <span>
              <strong>{option.label}</strong>
              <span>{option.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {participantMode !== 'synthetic' && (
        <div className="builder-format" style={{ marginTop: 16 }}>
          <strong>Participant identifiers<HelpTip topic="recruitmentIds" /></strong>
          <span className="muted">
            Participants sign up with an email and a password only; the platform assigns each of them a study-specific
            participant id. To link a recruitment id (Prolific, SONA, a panel), append it to the study link as{' '}
            <code>?PROLIFIC_PID=…</code>, <code>?participant=…</code> or <code>?pid=…</code> (for Prolific:{' '}
            <code>?PROLIFIC_PID={'{{%PROLIFIC_PID%}}'}</code>). It is stored as the participant's <code>externalId</code> and
            never becomes a public name. With manual arm assignment, the id must be one of the preassigned participant ids
            below; participants without it in their link are asked to type it.
          </span>
        </div>
      )}

      {participantMode === 'openCode' && (
        <fieldset className="builder-lock field" style={{ marginTop: 16 }} disabled={structureLocked}>
          <div className="field__label">
            <label htmlFor="user-ids">Preassigned participant IDs (optional)</label>
            <HelpTip topic="preassignedIds" />
          </div>
          <textarea
            id="user-ids"
            className="input"
            value={userIds}
            maxLength={EXPERIMENT_LIMITS.userIdsMaxLength}
            onChange={(event) => setUserIds(event.currentTarget.value)}
            placeholder={`participant_id,algorithm_id\n5f3c2a1b9e8d7c6b5a4f3e2d,popularity\n64b8f0e2c1a9d7e6f5b4a3c2,content-tags`}
          />
          <span className="muted">
            Leave empty for open enrollment. Add algorithm_id only when using manual recommender assignment. With
            manual assignment a participant claims a row by typing its id, so anyone who guesses an id can take that
            participant's place: use long random ids (your recruitment platform's participant ids, e.g. Prolific PIDs,
            or UUIDs), never short or numbered ids such as P001, P002.
          </span>
        </fieldset>
      )}

      {participantMode === 'emailInvites' && (
        <>
          <div className="field" style={{ marginTop: 16 }}>
            <label htmlFor="participant-emails">Participant email addresses</label>
            <textarea
              id="participant-emails"
              className="input"
              value={participantEmailsText}
              maxLength={EXPERIMENT_LIMITS.participantEmailsMax * (EXPERIMENT_LIMITS.participantEmailMaxLength + 2)}
              onChange={(event) => {
                setParticipantEmailsText(event.currentTarget.value)
                setInvitationDeliveries([])
              }}
              placeholder={'participant1@example.com\nparticipant2@example.com'}
            />
            <span className="muted">
              {participantEmails.length} unique recipient{participantEmails.length === 1 ? '' : 's'}. On publication, each receives a unique link that only works when signed in with the invited email address.
            </span>
            <span className="muted">
              Automatic delivery requires RESEND_API_KEY and EMAIL_FROM on the server. Unique links are generated as a fallback when email is not configured.
            </span>
          </div>
          <InvitationResults invitationDeliveries={invitationDeliveries} />
        </>
      )}

      {participantMode === 'synthetic' && (
        <>
          <div className="builder-grid" style={{ marginTop: 16 }}>
            <div className="field">
              <div className="field__label">
                <label htmlFor="openrouter-model">OpenRouter model ID</label>
                <HelpTip topic="syntheticParticipants" />
              </div>
              <input
                id="openrouter-model"
                className="input"
                value={openRouterModel}
                maxLength={EXPERIMENT_LIMITS.openRouterModelMaxLength}
                onChange={(event) => setOpenRouterModel(event.currentTarget.value)}
                placeholder="Provider/model-name"
              />
            </div>
            <div className="field">
              <label htmlFor="openrouter-key">{openRouterKeyRule.label}</label>
              <input
                id="openrouter-key"
                className="input"
                type="password"
                autoComplete="off"
                value={openRouterKey}
                onChange={(event) => setOpenRouterKey(event.currentTarget.value)}
                placeholder={openRouterKeyRule.placeholder}
                aria-required={openRouterKeyRule.required}
                aria-describedby="openrouter-key-note"
                maxLength={SYNTHETIC_LIMITS.openRouterApiKeyMaxLength}
              />
              <span id="openrouter-key-note" className="muted">{openRouterKeyRule.note}</span>
            </div>
            <div className="field">
              <label htmlFor="persona-count">Number of different personas</label>
              <input
                id="persona-count"
                className="input"
                type="number"
                min={1}
                max={EXPERIMENT_LIMITS.syntheticPersonasMax}
                value={syntheticPersonas.length}
                onChange={(event) => setSyntheticPersonaCount(Number(event.currentTarget.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="synthetic-run-total">Total experiment runs</label>
              <output id="synthetic-run-total" className="input">{syntheticRunCount}</output>
            </div>
          </div>

          <div className="builder-personas">
            {syntheticPersonas.map((persona, index) => (
              <div className="builder-persona" key={persona.id}>
                <div className="builder-persona__head">
                  <div className="field">
                    <label htmlFor={`persona-name-${persona.id}`}>Persona {index + 1} name</label>
                    <input
                      id={`persona-name-${persona.id}`}
                      className="input"
                      value={persona.name}
                      maxLength={EXPERIMENT_LIMITS.syntheticPersonaNameMaxLength}
                      onChange={(event) => updateSyntheticPersona(persona.id, { name: event.currentTarget.value })}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`persona-runs-${persona.id}`}>Number of runs</label>
                    <input
                      id={`persona-runs-${persona.id}`}
                      className="input"
                      type="number"
                      min={EXPERIMENT_LIMITS.syntheticPersonaRunCount.min}
                      max={EXPERIMENT_LIMITS.syntheticPersonaRunCount.max}
                      value={persona.runCount}
                      onChange={(event) => updateSyntheticPersona(persona.id, {
                        runCount: Math.max(
                          EXPERIMENT_LIMITS.syntheticPersonaRunCount.min,
                          Math.min(EXPERIMENT_LIMITS.syntheticPersonaRunCount.max, Number(event.currentTarget.value) || 1),
                        ),
                      })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor={`persona-description-${persona.id}`}>Persona description</label>
                  <textarea
                    id={`persona-description-${persona.id}`}
                    className="input"
                    value={persona.description}
                    maxLength={EXPERIMENT_LIMITS.syntheticPersonaDescriptionMaxLength}
                    onChange={(event) => updateSyntheticPersona(persona.id, { description: event.currentTarget.value })}
                    placeholder="Age range, interests, media habits, preferences, goals, and behavior."
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="builder-prompt-action">
            <button type="button" className="btn" onClick={() => setPromptEditorOpen(true)}>
              Modify prompts
            </button>
          </div>
        </>
      )}
    </section>
  )
}
