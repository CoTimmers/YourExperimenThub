import Spinner from './Spinner.tsx'

/**
 * Shown while the study language's dictionary loads (lib/i18n/participant.ts):
 * a spinner and no text, so a study in French never flashes English first.
 */
export default function ParticipantLoading() {
  return (
    <div className="page-fallback" aria-busy="true">
      <Spinner size={40} label="" />
    </div>
  )
}
