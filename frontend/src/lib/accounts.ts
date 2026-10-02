/** Participant accounts get a server-generated handle with this reserved prefix (researchers cannot choose it). */
export const PARTICIPANT_HANDLE_PREFIX = 'participant_'

/** Participant accounts have no public channel: never link them to `/channel/…`. */
export function isParticipantHandle(handle: string): boolean {
  return handle.startsWith(PARTICIPANT_HANDLE_PREFIX)
}
